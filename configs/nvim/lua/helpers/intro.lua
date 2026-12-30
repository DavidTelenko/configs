local ascii_anim = require 'helpers.ascii_anim'

local M = {}

local ns = vim.api.nvim_create_namespace 'ascii_anim_intro'
local dismiss_group = 'AsciiIntroDismiss'
local DEFAULT_SEPARATOR = string.rep('─', 44)

---@alias AsciiIntroSection 'version'|'about'|'commands'|'news'|'sponsor'

---@type AsciiIntroSection[]
M.DEFAULT_SECTIONS = { 'version', 'about', 'commands', 'news', 'sponsor' }

---@type AsciiAnimPlayer?
local active_player = nil
---@type table<string, AsciiAnimation>
local anim_cache = {}
---@type AsciiIntroOpts
local setup_opts = {}
---@type string?
local cached_version = nil

---@return string
local function get_version_string()
  if cached_version then
    return cached_version
  end
  local ok, res = pcall(vim.api.nvim_exec2, 'version', { output = true })
  if ok and res and res.output then
    local first_line = vim.trim(res.output):match '^[^\r\n]+'
    if first_line and first_line ~= '' then
      cached_version = first_line
      return cached_version
    end
  end
  cached_version = 'NVIM v' .. tostring(vim.version())
  return cached_version
end

---@param cmd string
---@param desc string
---@return AsciiAnimVirtLine
local function cmd_line(cmd, desc)
  return {
    { 'type  ', 'Normal' },
    { ':', 'SpecialKey' },
    { cmd, 'Identifier' },
    { '<Enter>', 'SpecialKey' },
    { desc, 'Normal' },
  }
end

---@type table<AsciiIntroSection, fun(): AsciiAnimVirtLine[]>
local SECTION_BUILDERS = {
  version = function()
    return {
      { { get_version_string(), 'String' } },
    }
  end,
  about = function()
    return {
      { { 'Nvim is open source and freely distributable', 'Normal' } },
      { { 'https://neovim.io/#chat', 'Normal' } },
    }
  end,
  commands = function()
    return {
      cmd_line('help nvim', '     if you are new! '),
      cmd_line('checkhealth', '   to optimize Nvim'),
      cmd_line('q', '             to exit         '),
      cmd_line('help', '          for help        '),
    }
  end,
  news = function()
    local v = vim.version()
    return {
      cmd_line(
        'help news',
        string.format('     for v%d.%d notes ', v.major, v.minor)
      ),
    }
  end,
  sponsor = function()
    return {
      { { 'Help poor children in Uganda!', 'Normal' } },
      cmd_line('help Kuwasha', '  for information '),
    }
  end,
}

---@param spec? AsciiIntroSection[]|table<AsciiIntroSection, boolean>
---@return AsciiIntroSection[]
local function resolve_sections(spec)
  if spec == nil then
    return M.DEFAULT_SECTIONS
  end
  if vim.islist(spec) then
    return spec
  end
  for key in pairs(spec) do
    if SECTION_BUILDERS[key] == nil then
      vim.notify(
        string.format("Unknown intro menu section: '%s'", tostring(key)),
        vim.log.levels.WARN
      )
    end
  end
  ---@type AsciiIntroSection[]
  local resolved = {}
  for _, name in ipairs(M.DEFAULT_SECTIONS) do
    if spec[name] then
      resolved[#resolved + 1] = name
    end
  end
  return resolved
end

---@param opts? AsciiIntroOpts
---@return AsciiAnimVirtLine[]
function M.build_menu_lines(opts)
  opts = opts or {}
  local sections = resolve_sections(opts.sections)
  local sep = opts.separator
  ---@type string?
  local sep_text = DEFAULT_SEPARATOR
  if sep == false then
    sep_text = nil
  elseif type(sep) == 'string' then
    sep_text = sep
  end

  ---@type AsciiAnimVirtLine[]
  local body = {}
  local added_sections = 0

  for _, name in ipairs(sections) do
    local builder = SECTION_BUILDERS[name]
    if not builder then
      vim.notify(
        string.format("Unknown intro menu section: '%s'", tostring(name)),
        vim.log.levels.WARN
      )
    else
      local lines = builder()
      if #lines > 0 then
        if added_sections > 0 and sep_text then
          body[#body + 1] = { { sep_text, 'NonText' } }
        end
        for _, line in ipairs(lines) do
          body[#body + 1] = line
        end
        added_sections = added_sections + 1
      end
    end
  end

  if #body == 0 then
    return {}
  end

  local gap = math.max(0, opts.gap ~= nil and opts.gap or 1)
  ---@type AsciiAnimVirtLine[]
  local result = {}
  for _ = 1, gap do
    result[#result + 1] = { { '', 'Normal' } }
  end
  for _, line in ipairs(body) do
    result[#result + 1] = line
  end
  return result
end

---@param buf integer
---@return boolean
local function is_empty_unnamed_buf(buf)
  if not vim.api.nvim_buf_is_valid(buf) then
    return false
  end
  if vim.api.nvim_buf_get_name(buf) ~= '' then
    return false
  end
  if vim.bo[buf].buftype ~= '' or vim.bo[buf].modified then
    return false
  end
  if vim.api.nvim_buf_line_count(buf) ~= 1 then
    return false
  end
  return vim.api.nvim_buf_get_lines(buf, 0, 1, false)[1] == ''
end

---@param path string
---@return AsciiAnimation?
local function load_cached(path)
  local cached = anim_cache[path]
  if cached then
    return cached
  end
  local ok, anim = pcall(ascii_anim.load, path)
  if not ok then
    vim.notify(
      'Failed to load intro animation: ' .. tostring(anim),
      vim.log.levels.WARN
    )
    return nil
  end
  anim_cache[path] = anim
  return anim
end

local function clear_dismiss_autocmds()
  pcall(vim.api.nvim_del_augroup_by_name, dismiss_group)
end

function M.stop()
  if active_player then
    local player = active_player
    active_player = nil
    player.stop()
  end
  clear_dismiss_autocmds()
end

---@return boolean
function M.is_active()
  return active_player ~= nil and active_player.is_running()
end

---@class AsciiIntroOpts
---@field path? string
---@field buf? integer
---@field win? integer
---@field force? boolean
---@field fps? number
---@field band_width? number
---@field shimmer_strength? number
---@field sections? AsciiIntroSection[]|table<AsciiIntroSection, boolean>
---@field separator? boolean|string
---@field gap? integer

---@param opts? AsciiIntroOpts
---@return boolean started
function M.show(opts)
  local merged = vim.tbl_extend('force', setup_opts, opts or {})
  M.stop()

  local buf = merged.buf or vim.api.nvim_get_current_buf()
  local win = merged.win or vim.api.nvim_get_current_win()
  if not merged.force and not is_empty_unnamed_buf(buf) then
    return false
  end

  local path = merged.path or (vim.fn.stdpath 'config' .. '/assets/nvim.ascii')
  local anim = load_cached(path)
  if not anim then
    return false
  end

  local footer_lines = M.build_menu_lines(merged)

  local group = vim.api.nvim_create_augroup(dismiss_group, { clear = true })
  vim.api.nvim_create_autocmd({
    'InsertEnter',
    'TextChanged',
    'TextChangedI',
    'BufReadPre',
    'BufNewFile',
    'BufFilePost',
    'BufLeave',
    'BufWinLeave',
    'BufWipeout',
    'BufDelete',
  }, {
    group = group,
    buffer = buf,
    once = true,
    callback = M.stop,
  })

  vim.api.nvim_create_autocmd('WinClosed', {
    group = group,
    callback = function(ev)
      if tonumber(ev.match) == win then
        M.stop()
      end
    end,
  })

  local player ---@type AsciiAnimPlayer?
  player = ascii_anim.play(buf, win, anim, {
    ns = ns,
    fps = merged.fps,
    band_width = merged.band_width,
    shimmer_strength = merged.shimmer_strength,
    footer_lines = footer_lines,
    on_stop = function()
      if active_player == player then
        active_player = nil
        clear_dismiss_autocmds()
      end
    end,
  })
  active_player = player

  vim.api.nvim_buf_attach(buf, false, {
    on_lines = function()
      if active_player == player then
        vim.schedule(function()
          if active_player == player then
            M.stop()
          end
        end)
      end
      return true
    end,
  })

  return true
end

---@param opts? AsciiIntroOpts
function M.setup(opts)
  setup_opts = opts or {}

  vim.api.nvim_create_autocmd('VimEnter', {
    group = vim.api.nvim_create_augroup('AsciiIntro', { clear = true }),
    once = true,
    callback = function()
      if vim.fn.argc(-1) > 0 then
        return
      end
      vim.schedule(function()
        M.show()
      end)
    end,
  })

  vim.api.nvim_create_user_command('AsciiIntro', function()
    M.show()
  end, { desc = 'Show animated ASCII intro logo in empty buffer' })
end

return M
