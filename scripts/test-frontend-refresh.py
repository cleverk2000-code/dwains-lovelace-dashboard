"""Test frontend registration against a fake HA runtime without I/O watchers."""
import asyncio
import importlib.util
from pathlib import Path
from types import ModuleType, SimpleNamespace
import sys
import tempfile

root = Path(__file__).resolve().parents[1] / "custom_components" / "dwains_dashboard"
def module(name, **values):
    m = ModuleType(name)
    m.__dict__.update(values)
    sys.modules[name] = m
    return m
module("homeassistant")
module("homeassistant.components")
module("homeassistant.components.frontend",
       add_extra_js_url=lambda hass, url: hass.urls.add(url),
       remove_extra_js_url=lambda hass, url: hass.urls.remove(url))
module("homeassistant.components.http", StaticPathConfig=lambda *a: a)
module("dd_test", __path__=[str(root)])
module("dd_test.runtime_data", get_domain_data=lambda hass: hass.data)
spec = importlib.util.spec_from_file_location("dd_test.load_plugins", root / "load_plugins.py")
p = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = p
spec.loader.exec_module(p)

class Hass:
    def __init__(self, folder):
        self.data = {}
        self.urls = {"other-integration.js"}
        self.events = []
        self.calls = 0
        self.config = SimpleNamespace(path=lambda _: str(folder))
        self.bus = SimpleNamespace(async_fire=lambda *args: self.events.append(args))
    async def async_add_executor_job(self, f, *a):
        self.calls += 1
        return f(*a)

async def test():
    with tempfile.TemporaryDirectory() as temp:
        folder = Path(temp)
        for name in p.ASSET_FILES:
            (folder / name).write_text(name)
        hass = Hass(folder)
        first = await p.async_refresh_frontend_plugins(hass)
        assert hass.calls == 1 and not hass.events and len(hass.urls) == 3
        old_urls = set(hass.urls)
        assert await p.async_refresh_frontend_plugins(hass, notify=True) == first
        assert hass.urls == old_urls and not hass.events
        (folder / p.ASSET_FILES[-1]).write_text("new bundle")
        second = await p.async_refresh_frontend_plugins(hass, notify=True)
        assert first != second and len(hass.urls) == 3
        assert hass.urls & old_urls == {"other-integration.js"}
        assert hass.events == [("dwains_dashboard_reload", {"frontend_revision": second})]
        (folder / p.ASSET_FILES[-1]).unlink()
        try:
            await p.async_refresh_frontend_plugins(hass, notify=True)
        except FileNotFoundError:
            pass
        else:
            raise AssertionError("Incomplete deployment should fail")
        assert len(hass.urls) == 3 and len(hass.events) == 1
        p.remove_frontend_plugins(hass)
        assert hass.urls == {"other-integration.js"}
        print("OK frontend refresh on demand; no event on unchanged assets; no unrelated URL removal")

asyncio.run(test())
