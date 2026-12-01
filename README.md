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
during a run. Closing the tab cancels its run. Reopen the app and click
**Organise** to restart from the directory's current contents. A restart waits
for any in-flight file operation to finish. Completed moves stay on disk.

The configured model receives filenames and sanitized previews. Reads of
`.env`, `.key`, and `.pem` files are blocked. The app scans other files for common
API key formats and credential assignments, flags matches, and redacts them
before returning a preview. Detection is pattern-based and can miss unrecognized
formats. With OpenAI configured, filenames and sanitized previews are sent to
OpenAI. Use a local model endpoint to process previews locally.

Each move into `Confidential/` requires its own approval in the activity panel.
Declining, disconnecting, or letting the prompt expire leaves the file in place
after flattening.

When more than one filing scheme fits, the agent can ask up to two
multiple-choice questions before moving files. Your answers persist across
runs and app restarts in `~/.local/state/openworker-organizer/preferences.json`.
Set `ORGANIZER_STATE_DIR` to use a different local state directory. After
you answer, later runs apply your saved choices and use defaults for any
remaining ambiguity. Confidential moves still require individual approval.

Run `npm test` for filesystem unit tests and `npm run test:e2e` for the HTTP,
native harness and tool-stream integration with a deterministic model fixture.
