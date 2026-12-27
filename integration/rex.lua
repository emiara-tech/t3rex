-- BEGIN t3rex prototype
do
  local function register(mode, key)
    local name = "t3rex_" .. string.lower(mode)
    rex.action{
      name = name, title = "Open T3Rex " .. mode, category = "Agents",
      keywords = "t3 code agents " .. mode,
      run = function(ctx)
        if ctx.server or not ctx.block_id then error("Choose a local Rex terminal first.", 0) end
        local proc = rex.block.call("com.superlogical.terminal", "process", {block_id = ctx.block_id})
        local cwd = proc and ((proc.foreground and proc.foreground.cwd) or (proc.child and proc.child.cwd))
        if not cwd then error("Cannot find the working directory of this pane.", 0) end
        local app = os.getenv("HOME") .. "/Applications/T3Rex " .. mode .. ".app"
        local result, err = rex.exec({"/usr/bin/open", "-n", app, "--args", "--cwd", cwd, "--block", ctx.block_id})
        if not result or not result.ok then error(err or result.stderr or "Could not open T3Rex", 0) end
        return {mode=mode, cwd=cwd}
      end,
    }
    rex.bind(key, name)
  end
  register("Companion", "ctrl+b>t")
  register("Workspace", "ctrl+b>shift+t")
end
-- END t3rex prototype
