import { execFile } from "node:child_process";

type Runner = (file: string, args: string[], timeout: number) => Promise<string>;

const run: Runner = (file, args, timeout) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { encoding: "utf8", timeout, maxBuffer: 1_000_000 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });

/** Use the existing macOS HTTPS proxy; no proxy settings or credentials are changed. */
export function systemProxy(settings: string): string | undefined {
  const value = (key: string) => settings.match(new RegExp(`^\\s*${key} : (.+)$`, "m"))?.[1].trim();
  if (value("HTTPSEnable") !== "1") return undefined;
  const host = value("HTTPSProxy");
  const port = Number(value("HTTPSPort"));
  if (!host || !/^[a-zA-Z0-9.:[\]-]+$/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535)
    return undefined;
  return `http://${host.includes(":") && !host.startsWith("[") ? `[${host}]` : host}:${port}`;
}

/** curl supports proxy environment variables; explicit system proxies cover GUI-launched Raycast. */
export async function downloadHolidayText(
  url: string,
  execute: Runner = run,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  let proxy: string | undefined;
  if (!env.https_proxy && !env.HTTPS_PROXY && !env.all_proxy && !env.ALL_PROXY) {
    try {
      proxy = systemProxy(await execute("/usr/sbin/scutil", ["--proxy"], 1500));
    } catch {
      // Without readable system proxy settings, curl still supports direct connections.
    }
  }
  return execute(
    "/usr/bin/curl",
    [
      "--disable",
      "--fail",
      "--silent",
      "--show-error",
      "--location",
      "--proto",
      "=https",
      "--proto-redir",
      "=https",
      "--connect-timeout",
      "4",
      "--max-time",
      "8",
      "--max-filesize",
      "1000000",
      ...(proxy ? ["--proxy", proxy] : []),
      "--url",
      url,
    ],
    9000,
  );
}
