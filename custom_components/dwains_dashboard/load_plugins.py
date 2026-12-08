import hashlib
import logging
from pathlib import Path
from homeassistant.components.frontend import add_extra_js_url, remove_extra_js_url
from homeassistant.components.http import StaticPathConfig

_LOGGER = logging.getLogger(__name__)

from .const import DOMAIN, FRONTEND_RESOURCE_REVISION, VERSION
from .runtime_data import get_domain_data

FRONTEND_PLUGIN_URLS = (
    f"/dwains_dashboard/js/dwains-dashboard-layout.js?version={VERSION}-{FRONTEND_RESOURCE_REVISION}",
    f"/dwains_dashboard/js/dwains-dashboard-loader.js?version={VERSION}-{FRONTEND_RESOURCE_REVISION}",
)
LEGACY_FRONTEND_PLUGIN_URLS = tuple(
    f"/dwains_dashboard/js/{artifact}?version={version}"
    for artifact in ("dwains-dashboard-layout.js", "dwains-dashboard-loader.js")
    for version in (
        VERSION,
        f"{VERSION}-3de7a027",
        f"{VERSION}-ba0829e0",
        f"{VERSION}-925fc26e",
        f"{VERSION}-53dd580c",
        f"{VERSION}-7b255ad5",
        f"{VERSION}-7b255ad5-r2",
        f"{VERSION}-2f2fb3cb",
        f"{VERSION}-2f2fb3cb-r1",
        f"{VERSION}-3667dc53",
        f"{VERSION}-3667dc53-r1",
        f"{VERSION}-212f8fbf",
        f"{VERSION}-212f8fbf-r1",
        f"{VERSION}-c109cd23",
        f"{VERSION}-c109cd23-r1",
        f"{VERSION}-eff23191",
        f"{VERSION}-eff23191-r1",
        f"{VERSION}-6ebb20e7",
        f"{VERSION}-6ebb20e7-r1",
        f"{VERSION}-6b927744",
        f"{VERSION}-6b927744-r1",
        f"{VERSION}-53e2d623",
        f"{VERSION}-53e2d623-r1",
        f"{VERSION}-12875f58",
        f"{VERSION}-12875f58-r1",
        f"{VERSION}-8c1b1aff",
        f"{VERSION}-8c1b1aff-r1",
        f"{VERSION}-41f5422c",
        f"{VERSION}-41f5422c-r1",
        f"{VERSION}-82e4ef5e",
        f"{VERSION}-82e4ef5e-r1",
        f"{VERSION}-bc804189",
        f"{VERSION}-bc804189-r1",
        f"{VERSION}-71a77fc8",
        f"{VERSION}-71a77fc8-r1",
        f"{VERSION}-f9fc795a",
        f"{VERSION}-f9fc795a-r1",
        f"{VERSION}-3fb68884",
        f"{VERSION}-3fb68884-r1",
        f"{VERSION}-1eb531d2",
        f"{VERSION}-1eb531d2-r1",
        f"{VERSION}-22354a9b",
        f"{VERSION}-22354a9b-r1",
        f"{VERSION}-3f5ed58c",
        f"{VERSION}-3f5ed58c-r1",
        f"{VERSION}-642c3d15",
        f"{VERSION}-642c3d15-r1",
        f"{VERSION}-9a2e0c26",
        f"{VERSION}-9a2e0c26-r1",
        f"{VERSION}-fe4b3d7f",
        f"{VERSION}-fe4b3d7f-r1",
        f"{VERSION}-8621c581",
        f"{VERSION}-8621c581-r1",
        f"{VERSION}-4669ce12",
        f"{VERSION}-4669ce12-r1",
        f"{VERSION}-991931b3",
        f"{VERSION}-991931b3-r1",
        f"{VERSION}-20605c70",
        f"{VERSION}-20605c70-r1",
        f"{VERSION}-0cb69ff3",
        f"{VERSION}-0cb69ff3-r1",
        f"{VERSION}-84a345a5",
        f"{VERSION}-84a345a5-r1",
        f"{VERSION}-cfc3ae35",
        f"{VERSION}-cfc3ae35-r1",
        f"{VERSION}-43f73acb",
        f"{VERSION}-43f73acb-r1",
        f"{VERSION}-0ea8f3d7",
        f"{VERSION}-0ea8f3d7-r1",
        f"{VERSION}-6ff0e341",
        f"{VERSION}-6ff0e341-r1",
    )
)
FRONTEND_PLUGINS_REGISTERED_KEY = "frontend_plugins_registered"
FRONTEND_URLS_KEY = "frontend_registered_urls"
FRONTEND_REVISION_KEY = "frontend_disk_revision"
ASSET_FILES = ("dwains-dashboard-layout.js", "dwains-dashboard-loader.js", "dwains-dashboard.js")
STATIC_PATH_REGISTERED_KEY = "frontend_static_path_registered"


def _disk_revision(directory: str) -> str:
    """Read the three deployed assets once, off the event loop."""
    digest = hashlib.sha256()
    for filename in ASSET_FILES:
        data = (Path(directory) / filename).read_bytes()
        digest.update(filename.encode("utf-8"))
        digest.update(len(data).to_bytes(8, "big"))
        digest.update(data)
    return f"{VERSION}-{digest.hexdigest()[:16]}"


def _urls_for_revision(revision: str) -> tuple[str, ...]:
    return tuple(f"/dwains_dashboard/js/{name}?version={revision}" for name in ASSET_FILES[:2])


def _safe_remove(hass, url):
    try:
        remove_extra_js_url(hass, url)
    except KeyError:
        pass


async def async_refresh_frontend_plugins(hass, *, notify: bool = False) -> str:
    """Refresh only on startup or an explicit reload; no polling or watchers."""
    revision = await hass.async_add_executor_job(
        _disk_revision, hass.config.path(f"custom_components/{DOMAIN}/js")
    )
    data = get_domain_data(hass)
    old = data.get(FRONTEND_URLS_KEY, ())
    new = _urls_for_revision(revision)
    if old == new:
        return revision
    # Remove only this integration's owned URLs, including old static versions.
    for url in set(old) | set(LEGACY_FRONTEND_PLUGIN_URLS) | set(FRONTEND_PLUGIN_URLS):
        if url not in new:
            _safe_remove(hass, url)
    for url in new:
        add_extra_js_url(hass, url)
    data[FRONTEND_URLS_KEY] = new
    data[FRONTEND_REVISION_KEY] = revision
    data[FRONTEND_PLUGINS_REGISTERED_KEY] = True
    if notify and old:
        hass.bus.async_fire("dwains_dashboard_reload", {"frontend_revision": revision})
    return revision


def remove_frontend_plugins(hass) -> None:
    """Remove the currently registered URLs, not the compiled-in versions."""
    data = get_domain_data(hass)
    for url in data.pop(FRONTEND_URLS_KEY, ()):
        _safe_remove(hass, url)
    data.pop(FRONTEND_PLUGINS_REGISTERED_KEY, None)
    data.pop(FRONTEND_REVISION_KEY, None)


async def load_plugins(hass, name):
    #_LOGGER.warning(f"load_plugins() version: {VERSION}")

    # Load the tiny layout preload FIRST so the custom view layout element is
    # defined before HA renders the dashboard view (the big bundle loads async
    # and otherwise loses the race -> "Configuration error" on the whole view).
    await async_refresh_frontend_plugins(hass)

    domain_data = get_domain_data(hass)
    if domain_data.get(STATIC_PATH_REGISTERED_KEY):
        return
    await hass.http.async_register_static_paths(
        [
            StaticPathConfig(
                "/dwains_dashboard/js",
                hass.config.path(f"custom_components/{name}/js"),
                True,
            )
        ]
    )
    domain_data[STATIC_PATH_REGISTERED_KEY] = True
