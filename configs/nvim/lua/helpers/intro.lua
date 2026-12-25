local ascii_anim = require 'helpers.ascii_anim'

local M = {}

local ns = vim.api.nvim_create_namespace 'ascii_anim_intro'
local dismiss_group = 'AsciiIntroDismiss'

---@type AsciiAnimPlayer?
local active_player = nil
---@type table<string, AsciiAnimation>
local anim_cache = {}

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

---@param opts? AsciiIntroOpts
---@return boolean started
function M.show(opts)
  opts = opts or {}
  M.stop()

  local buf = opts.buf or vim.api.nvim_get_current_buf()
  local win = opts.win or vim.api.nvim_get_current_win()
  if not opts.force and not is_empty_unnamed_buf(buf) then
    return false
  end

  local path = opts.path or (vim.fn.stdpath 'config' .. '/assets/nvim.ascii')
  local anim = load_cached(path)
  if not anim then
    return false
  end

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
    fps = opts.fps,
    band_width = opts.band_width,
    shimmer_strength = opts.shimmer_strength,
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
  vim.api.nvim_create_autocmd('VimEnter', {
    group = vim.api.nvim_create_augroup('AsciiIntro', { clear = true }),
    once = true,
    callback = function()
      if vim.fn.argc(-1) > 0 then
        return
      end
      vim.schedule(function()
        M.show(opts)
      end)
    end,
  })

  vim.api.nvim_create_user_command('AsciiIntro', function()
    M.show(opts)
  end, { desc = 'Show animated ASCII intro logo in empty buffer' })
end

return M
