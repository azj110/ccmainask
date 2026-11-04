// Vite supplies BASE_URL in the browser; plain Node imports have no env object.
export function stagePath(
  path: string,
  base: string = import.meta.env?.BASE_URL ?? "/",
): string {
  if (
    !/^\/(?:[A-Za-z0-9_-]+\/)*$/.test(base) ||
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.includes("#")
  )
    throw new Error("Invalid same-origin base or path");

  const pathname = path.split("?", 1)[0]!;
  if (
    pathname.includes("\\") ||
    pathname
      .split("/")
      .slice(1)
      .some((part) => {
        try {
          const decoded = decodeURIComponent(part);
          return (
            decoded === "." ||
            decoded === ".." ||
            /[\\/]/.test(decoded) ||
            [...decoded].some(
              (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
            )
          );
        } catch {
          return true;
        }
      })
  )
    throw new Error("Invalid same-origin path");

  return base === "/" ? path : `${base.slice(0, -1)}${path}`;
}
