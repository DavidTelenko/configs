import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const LINUX_CHROME_BINS = [
  "google-chrome",
  "google-chrome-stable",
  "chromium",
  "chromium-browser",
];

function isFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function which(cmd) {
  const pathEnv = process.env.PATH || "";
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const exts =
    process.platform === "win32"
      ? (process.env.PATHEXT || ".EXE;.CMD;.BAT;.COM")
          .split(";")
          .filter(Boolean)
      : [""];

  const hasExt = process.platform === "win32" && path.extname(cmd) !== "";
  const candidates = hasExt ? [cmd] : exts.map((ext) => `${cmd}${ext}`);

  for (const dir of dirs) {
    for (const name of candidates) {
      const full = path.join(dir, name);
      if (isFile(full)) {
        return full;
      }
    }
  }
  return null;
}

function findChromeWindows() {
  for (const name of ["chrome", "chrome.exe", "google-chrome"]) {
    const found = which(name);
    if (found) return found;
  }

  for (const hive of ["HKCU", "HKLM"]) {
    const res = spawnSync(
      "reg",
      [
        "query",
        `${hive}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe`,
        "/ve",
      ],
      { encoding: "utf8" }
    );
    if (res.status === 0 && res.stdout) {
      const match = res.stdout.match(/REG_\w+\s+(.+)/);
      if (match) {
        const candidate = match[1].trim();
        if (isFile(candidate)) return candidate;
      }
    }
  }

  const candidates = [
    path.join(process.env.PROGRAMFILES || "", "Google/Chrome/Application/chrome.exe"),
    path.join(process.env["PROGRAMFILES(X86)"] || "", "Google/Chrome/Application/chrome.exe"),
    path.join(process.env.LOCALAPPDATA || "", "Google/Chrome/Application/chrome.exe"),
  ];
  for (const candidate of candidates) {
    if (isFile(candidate)) return candidate;
  }
  return null;
}

function findChromeMacos() {
  for (const name of ["google-chrome", "chromium"]) {
    const found = which(name);
    if (found) return found;
  }

  const home = os.homedir();
  const candidates = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    path.join(home, "Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    path.join(home, "Applications/Chromium.app/Contents/MacOS/Chromium"),
  ];
  for (const candidate of candidates) {
    if (isFile(candidate)) return candidate;
  }
  return null;
}

export function findChrome() {
  if (process.platform === "win32") return findChromeWindows();
  if (process.platform === "darwin") return findChromeMacos();
  for (const name of LINUX_CHROME_BINS) {
    const found = which(name);
    if (found) return found;
  }
  return null;
}

async function waitForPageTarget(httpOrigin, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${httpOrigin}/json/list`);
      if (res.ok) {
        const targets = await res.json();
        const page = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
        if (page) return page.webSocketDebuggerUrl;
      }
    } catch {
      // Retry until DevTools HTTP endpoint responds
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("Timed out waiting for headless Chrome page target.");
}

function createCdpSession(ws) {
  let nextId = 1;
  const pending = new Map();

  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(String(event.data));
    if (msg.id === undefined) return;
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.error) {
      entry.reject(new Error(`CDP error (${msg.error.code}): ${msg.error.message}`));
    } else {
      entry.resolve(msg.result);
    }
  });

  ws.addEventListener("close", () => {
    for (const entry of pending.values()) {
      entry.reject(new Error("CDP WebSocket closed before response."));
    }
    pending.clear();
  });

  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evaluate(expression) {
    const res = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const desc =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        "Runtime.evaluate failed";
      throw new Error(desc);
    }
    return res.result?.value;
  }

  return { send, evaluate };
}

export async function withHeadlessChrome(chromeBin, fn) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "chrome-build-"));
  const proc = spawn(
    chromeBin,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      `--user-data-dir=${userDataDir}`,
      "--remote-debugging-port=0",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] }
  );

  let ws = null;
  try {
    const browserWsUrl = await new Promise((resolve, reject) => {
      let stderrBuf = "";
      const timer = setTimeout(() => {
        reject(new Error(`Timed out starting headless Chrome.\n${stderrBuf}`));
      }, 10000);

      proc.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Headless Chrome exited early (code ${code}).\n${stderrBuf}`));
      });

      proc.stderr.on("data", (chunk) => {
        stderrBuf += chunk.toString();
        const match = stderrBuf.match(/DevTools listening on (ws:\/\/\S+)/);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
    });

    const httpOrigin = browserWsUrl
      .replace(/^ws:/, "http:")
      .replace(/\/devtools\/browser\/.*$/, "");
    const pageWsUrl = await waitForPageTarget(httpOrigin);

    ws = new WebSocket(pageWsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", () => reject(new Error("Failed to open CDP WebSocket.")), {
        once: true,
      });
    });

    const cdp = createCdpSession(ws);
    return await fn(cdp);
  } finally {
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ id: 999999, method: "Browser.close" }));
      } catch {
        // Ignore close error
      }
      ws.close();
    }

    if (proc.exitCode === null) {
      await new Promise((resolve) => {
        const killTimer = setTimeout(() => {
          try {
            proc.kill();
          } catch {
            // Already exited
          }
          resolve();
        }, 500);
        proc.once("exit", () => {
          clearTimeout(killTimer);
          resolve();
        });
      });
    }

    fs.rmSync(userDataDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
}
