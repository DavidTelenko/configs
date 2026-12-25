---@class AsciiAnimColor
---@field [1] integer R (0..255)
---@field [2] integer G (0..255)
---@field [3] integer B (0..255)

---@class AsciiAnimation
---@field width integer
---@field height integer
---@field char_aspect number
---@field fps number
---@field frames integer
---@field band_width number
---@field shimmer_strength number
---@field palette table<string, AsciiAnimColor>
---@field chars string[]
---@field colors string[]

---@class AsciiAnimRenderOpts
---@field frames? integer
---@field band_width? number
---@field shimmer_strength? number
---@field char_aspect? number
---@field no_color? boolean
---@field animate? boolean
---@field light_gradient? AsciiAnimColor[]
---@field left_pad? integer
---@field top_pad? integer

---@alias AsciiAnimVirtLine { [1]: string, [2]: string? }[]

---@class AsciiAnimPlayOpts: AsciiAnimRenderOpts
---@field fps? number
---@field static? boolean
---@field loops? integer
---@field center? boolean
---@field ns? integer
---@field on_stop? fun()
---@field footer_lines? AsciiAnimVirtLine[]

---@class AsciiAnimPlayer
---@field stop fun()
---@field is_running fun(): boolean

local M = {}

local FILE_MAGIC = 'ASCII-ANIM v1'
local DEFAULT_CHAR_ASPECT = 2.4
local DEFAULT_FPS = 25.0
local DEFAULT_FRAMES = 60
local DEFAULT_BAND_WIDTH = 8.0
local DEFAULT_SHIMMER_STRENGTH = 0.85

---@type AsciiAnimColor
local FALLBACK_COLOR = { 200, 200, 200 }
---@type AsciiAnimColor
local WHITE = { 255, 255, 255 }

---@type table<string, string>
local hl_cache = {}
local default_ns = vim.api.nvim_create_namespace 'ascii_anim'

vim.api.nvim_create_autocmd('ColorScheme', {
  group = vim.api.nvim_create_augroup('AsciiAnimHlCache', { clear = true }),
  callback = function()
    hl_cache = {}
  end,
})

---@param x number
---@return integer
local function round(x)
  return math.floor(x + 0.5)
end

---@param s string
---@return string
local function trim(s)
  return (s:gsub('^%s+', ''):gsub('%s+$', ''))
end

---@param value string
---@return AsciiAnimColor
function M.parse_rgb(value)
  local raw = trim(value)
  if raw:sub(1, 1) == '#' then
    local hex = raw:sub(2)
    if #hex == 3 then
      hex = hex:sub(1, 1):rep(2)
        .. hex:sub(2, 2):rep(2)
        .. hex:sub(3, 3):rep(2)
    end
    if #hex ~= 6 or not hex:match '^%x%x%x%x%x%x$' then
      error(
        string.format(
          "Invalid hex color '%s'. Expected #RRGGBB or #RGB.",
          value
        )
      )
    end
    return {
      tonumber(hex:sub(1, 2), 16),
      tonumber(hex:sub(3, 4), 16),
      tonumber(hex:sub(5, 6), 16),
    }
  end

  local parts = vim.split(raw, ',', { plain = true })
  if #parts ~= 3 then
    error(
      string.format("Invalid RGB color '%s'. Expected R,G,B or #RRGGBB.", value)
    )
  end

  ---@type integer[]
  local channels = {}
  for i = 1, 3 do
    local p = trim(parts[i])
    local n = tonumber(p)
    if not n or n ~= math.floor(n) then
      error(
        string.format(
          "Invalid RGB color '%s'. Expected integers in 0..255.",
          value
        )
      )
    end
    if n < 0 or n > 255 then
      error(string.format('RGB channels must be in 0..255, got %d.', n))
    end
    channels[i] = n
  end
  return { channels[1], channels[2], channels[3] }
end

---@param color AsciiAnimColor
---@return string
function M.format_hex(color)
  return string.format('#%02x%02x%02x', color[1], color[2], color[3])
end

---@param color AsciiAnimColor
---@return number
function M.color_luminance(color)
  return 0.2126 * color[1] + 0.7152 * color[2] + 0.0722 * color[3]
end

---@param a AsciiAnimColor
---@param b AsciiAnimColor
---@param t number
---@return AsciiAnimColor
function M.lerp_color(a, b, t)
  local clamped = math.max(0.0, math.min(1.0, t))
  return {
    round(a[1] + (b[1] - a[1]) * clamped),
    round(a[2] + (b[2] - a[2]) * clamped),
    round(a[3] + (b[3] - a[3]) * clamped),
  }
end

---@param text string
---@return AsciiAnimation
function M.parse(text)
  local normalized = text:gsub('\r\n', '\n'):gsub('\r', '\n')
  local raw_lines = vim.split(normalized, '\n', { plain = true })
  if #raw_lines > 0 and raw_lines[#raw_lines] == '' then
    table.remove(raw_lines)
  end

  if #raw_lines == 0 or trim(raw_lines[1]) ~= FILE_MAGIC then
    error(string.format("Invalid .ascii file header; expected '%s'.", FILE_MAGIC))
  end

  ---@type table<string, string>
  local meta = {}
  ---@type table<string, AsciiAnimColor>
  local palette = {}
  ---@type string[]
  local chars = {}
  ---@type string[]
  local colors = {}

  local section = 'header'
  ---@type integer?
  local expected_height = nil

  for i = 2, #raw_lines do
    local line = raw_lines[i]
    if section == 'header' then
      if line == '[palette]' then
        local h = tonumber(meta.height)
        if not h then
          error 'Missing required header field: height'
        end
        expected_height = h
        section = 'palette'
      elseif trim(line) ~= '' then
        local eq = line:find('=', 1, true)
        if not eq then
          error(string.format('Malformed header line: %q', line))
        end
        local k = trim(line:sub(1, eq - 1))
        local v = trim(line:sub(eq + 1))
        meta[k] = v
      end
    elseif section == 'palette' then
      if line == '[chars]' then
        section = 'chars'
      elseif trim(line) ~= '' then
        if #line < 3 or line:sub(2, 2) ~= '=' then
          error(string.format('Malformed palette entry: %q', line))
        end
        local key = line:sub(1, 1)
        if key == ' ' then
          error 'Palette key cannot be a space character.'
        end
        palette[key] = M.parse_rgb(line:sub(3))
      end
    elseif section == 'chars' then
      if
        line == '[colors]'
        and (expected_height == nil or #chars >= expected_height)
      then
        section = 'colors'
      else
        chars[#chars + 1] = line
      end
    elseif section == 'colors' then
      colors[#colors + 1] = line
    end
  end

  local width = tonumber(meta.width)
  local height = tonumber(meta.height)
  if not width or not height then
    error 'Missing required header field: width/height'
  end

  local char_aspect = tonumber(meta.char_aspect) or DEFAULT_CHAR_ASPECT
  local fps = tonumber(meta.fps) or DEFAULT_FPS
  local frames = tonumber(meta.frames) or DEFAULT_FRAMES
  local band_width = tonumber(meta.band_width) or DEFAULT_BAND_WIDTH
  local shimmer_strength = tonumber(meta.shimmer_strength)
    or DEFAULT_SHIMMER_STRENGTH

  if width <= 0 or height <= 0 then
    error(string.format('Invalid dimensions %dx%d in .ascii file.', width, height))
  end
  if #chars ~= height or #colors ~= height then
    error(
      string.format(
        'Grid height mismatch: header=%d, chars=%d, colors=%d.',
        height,
        #chars,
        #colors
      )
    )
  end

  for idx = 1, height do
    local cline = chars[idx]
    local kline = colors[idx]
    if #cline ~= width or #kline ~= width then
      error(
        string.format(
          'Row %d width mismatch: header=%d, chars=%d, colors=%d.',
          idx - 1,
          width,
          #cline,
          #kline
        )
      )
    end
    for col = 1, width do
      local ch = cline:sub(col, col)
      local key = kline:sub(col, col)
      if ch ~= ' ' and key ~= ' ' and palette[key] == nil then
        error(
          string.format('Unknown palette key %q at row %d.', key, idx - 1)
        )
      end
    end
  end

  return {
    width = width,
    height = height,
    char_aspect = char_aspect,
    fps = fps,
    frames = frames,
    band_width = band_width,
    shimmer_strength = shimmer_strength,
    palette = palette,
    chars = chars,
    colors = colors,
  }
end

---@param path string
---@return AsciiAnimation
function M.load(path)
  local f, err = io.open(path, 'r')
  if not f then
    error(string.format("Failed to open '%s': %s", path, err or 'unknown'))
  end
  local text = f:read '*a'
  f:close()
  return M.parse(text)
end

---@param palette table<string, AsciiAnimColor>
---@return AsciiAnimColor[]
function M.build_shimmer_gradient(palette)
  ---@type table<string, AsciiAnimColor>
  local seen = {}
  ---@type AsciiAnimColor[]
  local unique = {}

  for _, color in pairs(palette) do
    local id = string.format('%d,%d,%d', color[1], color[2], color[3])
    if not seen[id] then
      seen[id] = color
      unique[#unique + 1] = color
    end
  end

  if #unique == 0 then
    return { FALLBACK_COLOR }
  end

  table.sort(unique, function(a, b)
    local la = M.color_luminance(a)
    local lb = M.color_luminance(b)
    if la ~= lb then
      return la < lb
    end
    if a[1] ~= b[1] then
      return a[1] < b[1]
    end
    if a[2] ~= b[2] then
      return a[2] < b[2]
    end
    return a[3] < b[3]
  end)

  local start_idx = math.floor(#unique / 2) + 1
  ---@type AsciiAnimColor[]
  local gradient = {}
  for i = start_idx, #unique do
    gradient[#gradient + 1] = unique[i]
  end
  return gradient
end

---@param gradient AsciiAnimColor[]
---@param t number
---@return AsciiAnimColor
function M.sample_gradient(gradient, t)
  if #gradient == 1 then
    return gradient[1]
  end
  local clamped = math.max(0.0, math.min(1.0, t))
  local scaled = clamped * (#gradient - 1)
  local lo = math.floor(scaled)
  local hi = math.min(#gradient - 1, lo + 1)
  local frac = scaled - lo
  return M.lerp_color(gradient[lo + 1], gradient[hi + 1], frac)
end

---@param hex string
---@return string
local function get_hl_group(hex)
  local cached = hl_cache[hex]
  if cached then
    return cached
  end
  local name = 'AsciiAnim_' .. hex:sub(2)
  vim.api.nvim_set_hl(0, name, { fg = hex })
  hl_cache[hex] = name
  return name
end

---@param anim AsciiAnimation
---@param frame integer
---@param opts? AsciiAnimRenderOpts
---@return { [1]: string, [2]: string? }[][]
function M.render_virt_lines(anim, frame, opts)
  opts = opts or {}
  local total_frames = math.max(1, opts.frames or anim.frames)
  local half_width = math.max(1e-6, opts.band_width or anim.band_width)
  local strength = opts.shimmer_strength ~= nil and opts.shimmer_strength
    or anim.shimmer_strength
  local aspect = opts.char_aspect or anim.char_aspect
  local no_color = opts.no_color == true
  local animate = opts.animate ~= false
  local gradient = opts.light_gradient or M.build_shimmer_gradient(anim.palette)
  local left_pad = math.max(0, opts.left_pad or 0)
  local top_pad = math.max(0, opts.top_pad or 0)

  local progress = (frame % total_frames) / total_frames
  local front = progress
      * (anim.width + anim.height * aspect + half_width * 2.0)
    - half_width

  ---@type { [1]: string, [2]: string? }[][]
  local virt_lines = {}
  for _ = 1, top_pad do
    virt_lines[#virt_lines + 1] = { { '', 'Normal' } }
  end

  local pad_str = left_pad > 0 and string.rep(' ', left_pad) or nil

  for row_idx = 1, anim.height do
    local row = row_idx - 1
    local line = anim.chars[row_idx]
    local color_line = anim.colors[row_idx]

    ---@type { [1]: string, [2]: string? }[]
    local chunks = {}
    if pad_str then
      chunks[1] = { pad_str, 'Normal' }
    end

    ---@type string?
    local run_hl = nil
    ---@type string[]
    local run_chars = {}

    local function flush_run()
      if #run_chars == 0 then
        return
      end
      chunks[#chunks + 1] = { table.concat(run_chars), run_hl }
      run_chars = {}
    end

    for col_idx = 1, anim.width do
      local col = col_idx - 1
      local ch = line:sub(col_idx, col_idx)
      local key = color_line:sub(col_idx, col_idx)
      local hl = 'Normal'

      if ch ~= ' ' and not no_color then
        local base = anim.palette[key] or FALLBACK_COLOR
        local color = base
        if animate and strength > 0.0 then
          local position = col + row * aspect
          local shimmer = math.max(
            0.0,
            math.min(1.0, 1.0 - math.abs(position - front) / half_width)
          )
          local intensity = shimmer * strength
          if intensity > 0.0 then
            local palette_light = M.sample_gradient(gradient, shimmer)
            local light_target = M.lerp_color(palette_light, WHITE, shimmer)
            color = M.lerp_color(base, light_target, intensity)
          end
        end
        hl = get_hl_group(M.format_hex(color))
      end

      if hl ~= run_hl then
        flush_run()
        run_hl = hl
      end
      run_chars[#run_chars + 1] = ch
    end
    flush_run()

    virt_lines[#virt_lines + 1] = chunks
  end

  return virt_lines
end

---@param chunks AsciiAnimVirtLine
---@return integer
local function virt_line_width(chunks)
  local width = 0
  for i = 1, #chunks do
    width = width + vim.fn.strdisplaywidth(chunks[i][1])
  end
  return width
end

---@param chunks AsciiAnimVirtLine
---@param avail_width integer
---@return AsciiAnimVirtLine
local function center_virt_line(chunks, avail_width)
  if #chunks == 0 then
    return { { '', 'Normal' } }
  end
  local pad = math.max(0, math.floor((avail_width - virt_line_width(chunks)) / 2))
  if pad == 0 then
    return chunks
  end
  ---@type AsciiAnimVirtLine
  local centered = { { string.rep(' ', pad), 'Normal' } }
  for i = 1, #chunks do
    centered[i + 1] = chunks[i]
  end
  return centered
end

---@param win integer
---@param anim AsciiAnimation
---@param extra_height? integer
---@return integer left_pad, integer top_pad, integer avail_width
local function compute_centering(win, anim, extra_height)
  if not vim.api.nvim_win_is_valid(win) then
    return 0, 0, 0
  end
  local win_width = vim.api.nvim_win_get_width(win)
  local win_height = vim.api.nvim_win_get_height(win)
  local info = vim.fn.getwininfo(win)[1]
  local textoff = info and info.textoff or 0
  local avail_width = math.max(0, win_width - textoff)
  local left_pad = math.max(0, math.floor((avail_width - anim.width) / 2))
  local total_height = anim.height + (extra_height or 0)
  -- Line 0 occupies the first screen row; virt_lines start right below it.
  local top_pad = math.max(0, math.floor((win_height - total_height) / 2) - 1)
  return left_pad, top_pad, avail_width
end

---@param buf integer
---@param win integer
---@param anim AsciiAnimation
---@param opts? AsciiAnimPlayOpts
---@return AsciiAnimPlayer
function M.play(buf, win, anim, opts)
  opts = opts or {}
  local ns = opts.ns or default_ns
  local center = opts.center ~= false
  local static = opts.static == true
  local total_frames = math.max(1, opts.frames or anim.frames)
  local loops = opts.loops or 0
  local max_frames = loops > 0 and (loops * total_frames) or nil
  local light_gradient = opts.light_gradient
    or M.build_shimmer_gradient(anim.palette)

  local running = true
  local timer = nil ---@type uv.uv_timer_t?
  local frame = 0

  local function stop()
    if not running then
      return
    end
    running = false
    if timer then
      if not timer:is_closing() then
        timer:stop()
        timer:close()
      end
      timer = nil
    end
    if vim.api.nvim_buf_is_valid(buf) then
      pcall(vim.api.nvim_buf_clear_namespace, buf, ns, 0, -1)
    end
    if opts.on_stop then
      opts.on_stop()
    end
  end

  local function draw(current_frame, animate)
    if
      not running
      or not vim.api.nvim_buf_is_valid(buf)
      or not vim.api.nvim_win_is_valid(win)
      or vim.api.nvim_win_get_buf(win) ~= buf
    then
      stop()
      return
    end

    local footer_lines = opts.footer_lines
    local footer_height = footer_lines and #footer_lines or 0
    local left_pad = opts.left_pad or 0
    local top_pad = opts.top_pad or 0
    local avail_width = 0
    if center then
      left_pad, top_pad, avail_width =
        compute_centering(win, anim, footer_height)
    end

    local virt_lines = M.render_virt_lines(anim, current_frame, {
      frames = total_frames,
      band_width = opts.band_width,
      shimmer_strength = opts.shimmer_strength,
      char_aspect = opts.char_aspect,
      no_color = opts.no_color,
      animate = animate,
      light_gradient = light_gradient,
      left_pad = left_pad,
      top_pad = top_pad,
    })

    if footer_lines and footer_height > 0 then
      for i = 1, footer_height do
        local line = footer_lines[i]
        if center then
          virt_lines[#virt_lines + 1] = center_virt_line(line, avail_width)
        elseif left_pad > 0 then
          ---@type AsciiAnimVirtLine
          local padded = { { string.rep(' ', left_pad), 'Normal' } }
          for j = 1, #line do
            padded[j + 1] = line[j]
          end
          virt_lines[#virt_lines + 1] = padded
        else
          virt_lines[#virt_lines + 1] = line
        end
      end
    end

    vim.api.nvim_buf_set_extmark(buf, ns, 0, 0, {
      id = 1,
      virt_lines = virt_lines,
      virt_lines_above = false,
    })
  end

  if static then
    draw(0, false)
    return {
      stop = stop,
      is_running = function()
        return running
      end,
    }
  end

  local target_fps = math.max(1.0, opts.fps or anim.fps)
  local delay_ms = math.max(1, round(1000 / target_fps))

  timer = assert(vim.uv.new_timer())
  timer:start(
    0,
    delay_ms,
    vim.schedule_wrap(function()
      if not running then
        return
      end
      if max_frames and frame >= max_frames then
        stop()
        return
      end
      draw(frame, true)
      frame = frame + 1
    end)
  )

  return {
    stop = stop,
    is_running = function()
      return running
    end,
  }
end

return M
