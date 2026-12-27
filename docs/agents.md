# Agents, models and MCP

## Inside Fiducial

Open a project and type into the command line under the drawing. A command such as `rotate R4 90` runs at once and needs no model. A sentence goes to an agent: the specialist for the view you are in, or another one or a workflow that you pick beside the line. The agent reads the project with the same tools you have, edits a copy, runs the checks, and sends a proposal. You see each step, the reasons, and the checks before and after. Approve it, reject it, or look at it on the drawing first.

Nothing is chosen for you. Under Settings, AI, connect a service: Fiducial asks it for its list of models, which also tests the address and the key, and saves it only if that worked. Then choose the model that all agents use. One agent can have a different one. Keys are encrypted on disk and never sent back to the browser.

- **On this computer:** Ollama and LM Studio need no key, and designs stay on the machine.
- **Online, with your own key:** OpenAI, Google Gemini, Claude and OpenRouter.
- **Another service:** any server that speaks the OpenAI chat format, such as vLLM. Give its address and, if needed, a key.

The model has to support tool calls. You can limit dollars per day, tokens per day and steps per run. The limits start at $5 and 30 steps. Fiducial knows the prices of Claude models only, and counts local models as free. For any other model the dollar limit cannot stop an agent, so set a token limit.

Notes for Claude: leave the key empty to use a sign-in made with `ant auth login`. If `ANTHROPIC_API_KEY` is set, Claude works without being connected, with `claude-opus-5-6` until you choose another model. Anthropic keeps requests to that model for 30 days, and it is not available to accounts with zero data retention: choose `claude-opus-5-5` there. If a model declines a request, Anthropic's API may answer with another Claude model instead.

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
