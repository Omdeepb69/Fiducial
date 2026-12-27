# Agents, models and MCP

## Inside Fiducial

Open a project and type into the command line under the drawing. A command such as `rotate R4 90` runs at once and needs no model. A sentence goes to an agent: the specialist for the view you are in, or another one or a workflow that you pick beside the line. The agent reads the project with the same tools you have, edits a copy, runs the checks, and sends a proposal. You see each step, the reasons, and the checks before and after. Approve it, reject it, or look at it on the drawing first.

Under Settings you choose the model for each agent, set a daily limit in dollars or tokens and a limit on steps per run, and see what was spent. The limit starts at $5 a day and 30 steps. Keys are encrypted on disk and never sent back to the browser.

- **Claude** is the default (`claude-opus-5-6`). Sign in with `ant auth login`, or paste an API key. Anthropic keeps requests to this model for 30 days, and it is not available to accounts with zero data retention: choose `claude-opus-5-5` there. If the model declines a request, Anthropic's API may answer with another Claude model instead.
- **OpenAI-compatible servers** work with a base address and, if needed, a key. This covers Ollama, LM Studio, vLLM and most hosted providers. The model has to support tool calls.

What an agent reads, it may send to the provider you chose: the project, comments, build output and research. Use a local model for a design that must not leave your computer.

## From another AI client

```json
{
  "mcpServers": {
    "fiducial": { "command": "node", "args": ["--no-warnings", "/path/to/fiducial/packages/mcp/src/main.ts"] }
  }
}
```

For Claude Code: `claude mcp add fiducial -- node --no-warnings /path/to/fiducial/packages/mcp/src/main.ts`

Add `--read-only` to leave out every tool that changes something. The server uses the same data folder as the desktop app, and lists every specialist as a prompt.

A client opens a project, edits a draft and calls `submit_changes`. That puts a proposal in your review list. No MCP tool can approve one.
