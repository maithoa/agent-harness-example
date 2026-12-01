# Local File Organiser

Requires Node.js 22 and a supported OpenWorker native runtime. Run `npm ci`, set
`MODEL_ID` and `OPENAI_API_KEY`, then run `npm start` and open
http://127.0.0.1:3000. To use a local OpenAI-compatible chat-completions server,
set `MODEL_BASE_URL` (for example `http://127.0.0.1:11434/v1`) and `MODEL_ID`.

Choose a directory, then click **Organise** to authorize file moves for that run.
Relative paths start at your home directory. The app scans for regular files and
directories, flattens the tree, and streams the model's categorisation tool
calls. Leftover root files go into extension-based folders. Duplicate names
receive numeric suffixes. The move implementation requires hard-link support
and a single filesystem. Keep other writers out of the selected directory
during a run. Reopening the browser after a disconnect allows a new run once
the current run finishes.

The configured model receives file names and any text previews it requests.
With OpenAI configured, that information is sent to OpenAI. Use a local model
endpoint to process previews locally.

Run `npm test` for filesystem unit tests and `npm run test:e2e` for the HTTP,
native harness and tool-stream integration with a deterministic model fixture.
