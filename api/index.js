const { handleApi } = require("../server/api");

module.exports = async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  let pathname = url.pathname;
  if (!pathname.startsWith("/api/") || pathname === "/api/index") {
    pathname = `/api/${url.searchParams.get("__path") || ""}`;
  }
  await handleApi(req, res, pathname);
};
