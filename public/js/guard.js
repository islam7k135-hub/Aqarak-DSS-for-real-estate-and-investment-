(function () {
  function toLogin() {
    window.__aqarakRedirecting = true;
    document.documentElement.style.visibility = "hidden";
    var here = location.pathname.split("/").pop() || "/";
    location.replace("auth?next=" + encodeURIComponent(here + location.search + location.hash) + "#login");
  }
  try {
    var me = JSON.parse(localStorage.getItem("aqarak_me") || "null");
    if (!me || !me.id) toLogin();
  } catch (e) { toLogin(); }
})();
