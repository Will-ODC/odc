/** A refused start-up configuration. The message names the variable, never its value. */
export class ConfigError extends Error {
  override name = "ConfigError";
}
