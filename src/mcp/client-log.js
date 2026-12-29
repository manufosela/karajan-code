/**
 * HU-6295: sends a logging message to the MCP client, best-effort: neither a throw nor a
 * rejected promise of server.sendLoggingMessage reaches the caller or stays unhandled.
 * A module of its own with no imports, so every MCP module shares the one helper.
 * @param {{ sendLoggingMessage: (message: object) => unknown }} server
 * @param {{ level: string, logger: string, data: unknown }} message
 */
export function sendClientLog(server, message) {
  try {
    Promise.resolve(server.sendLoggingMessage(message)).catch(() => {});
  } catch {
    // best-effort: a client that cannot take the message never stops the caller
  }
}
