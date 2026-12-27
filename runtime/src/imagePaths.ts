/** Where Floq's own commands live: /usr/local/bin in the image, FLOQ_BIN_DIR in the Native engine (native/engine.mjs). */
const native = process.env.FLOQ_BIN_DIR?.trim().replaceAll("\\", "/").replace(/\/+$/, "") || null;

export const NATIVE_ENGINE = native !== null;

/** A script of Floq. The image drops the ending of the ones that are commands. */
export function imageBin(name: string): string {
  if (!native) return "/usr/local/bin/" + name;
  return `${native}/${/\.mjs$/.test(name) ? name : name + ".mjs"}`;
}

/** A command an agent's program can start directly. Windows needs the .cmd beside the script. */
export function imageCommand(name: string): string {
  return native ? `${native}/${name}${process.platform === "win32" ? ".cmd" : ""}` : "/usr/local/bin/" + name;
}

/** Shell text that runs one of Floq's scripts with Node. Native names its own Node, whose path can hold spaces. */
export function nodeCommand(script: string): string {
  return native ? `"${process.execPath.replaceAll("\\", "/")}" "${script}"` : `node ${script}`;
}
