return {
  'mfussenegger/nvim-lint',
  event = { 'BufReadPost', 'BufNewFile', 'BufWritePost', 'DirChanged' },
  config = function()
    local lint = require 'lint'
    local h = require 'helpers.general'

    local function setup()
      local js_ts_linters = h.first {
        h.require_config 'eslint_d',
        h.require_config 'oxlint',
      }

      lint.linters_by_ft = {
        cpp = { 'cpplint' },
        javascript = js_ts_linters,
        javascriptreact = js_ts_linters,
        kotlin = { 'ktlint' },
        python = { 'pylint' },
        svelte = js_ts_linters,
        typescript = js_ts_linters,
        typescriptreact = js_ts_linters,
        markdown = { 'cspell', 'markdownlint' },
        sql = { 'sqruff' },
      }
    end

    local function has_cspell_config(buf)
      local markers = require('helpers.root_markers').cspell
      local bufname = vim.api.nvim_buf_get_name(buf)
      if bufname ~= '' and vim.fs.root(bufname, markers) ~= nil then
        return true
      end
      return not vim.tbl_isempty(h.require_config 'cspell')
    end

    local function try_lint_buf(buf)
      if
        not vim.api.nvim_buf_is_valid(buf)
        or buf ~= vim.api.nvim_get_current_buf()
      then
        return
      end

      if vim.bo[buf].buftype ~= '' then
        return
      end

      lint.try_lint()

      local ft_linters = lint.linters_by_ft[vim.bo[buf].filetype] or {}
      if
        not vim.tbl_contains(ft_linters, 'cspell')
        and has_cspell_config(buf)
        and vim.fn.executable 'cspell' == 1
      then
        lint.try_lint 'cspell'
      end
    end

    setup()

    -- Lint auto command
    vim.api.nvim_create_autocmd({ 'BufEnter', 'BufWritePost', 'InsertLeave' }, {
      group = vim.api.nvim_create_augroup('LintAutoCmd', {
        clear = true,
      }),
      callback = function(args)
        try_lint_buf(args.buf)
      end,
    })

    vim.api.nvim_create_autocmd('DirChanged', {
      group = vim.api.nvim_create_augroup('LintDirChanged', {
        clear = true,
      }),
      callback = setup,
    })

    --- TODO: find a better way to offload some sections in lualine
    local lualine = require 'lualine'
    local sections = lualine.get_config().sections

    table.insert(sections.lualine_x, function()
      local linters = lint.get_running(0)
      if #linters == 0 then
        return '󰕥'
      end
      return table.concat(linters, ', ') .. ' 󰶚'
    end)

    require('lualine').setup {
      sections = sections,
    }

    -- Trigger linting for the buffer that caused lazy-loading
    try_lint_buf(vim.api.nvim_get_current_buf())
  end,
}
