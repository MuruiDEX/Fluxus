function applicationOrigin(value) {
  const url = URL.parse(value ?? "");
  if (
    !url || url.protocol !== "https:" || url.username || url.password
    || url.pathname !== "/" || url.search || url.hash
    || value.includes("?") || value.includes("#")
  ) {
    throw new Error("Set FLUXUS_DESKTOP_ORIGIN to the HTTPS origin of the Fluxus LIVE frontend.");
  }
  return url.origin;
}

function isAppPage(value, origin) {
  const url = URL.parse(value);
  return url?.protocol === "https:" && !url.username && !url.password && url.origin === origin;
}

module.exports = { applicationOrigin, isAppPage };
