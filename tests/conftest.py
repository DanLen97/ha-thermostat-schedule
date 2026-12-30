"""HA boundary fixtures for the bundled card's optional frontend module."""
import pytest
from homeassistant.components import frontend
from pytest_homeassistant_custom_component.common import MockModule, mock_integration


@pytest.fixture(autouse=True)
def mock_frontend_setup(request):
    """Keep the pinned backend suite headless, without frontend web assets."""
    if "hass" not in request.fixturenames:
        return
    hass = request.getfixturevalue("hass")

    async def setup(_hass, _config):
        # Same URL-set semantics as real HA; omit the large frontend package
        # and unrelated panels. Targeted tests may patch the public methods.
        _hass.data[frontend.DATA_EXTRA_MODULE_URL] = frontend.UrlManager(lambda *_: None, [])
        return True

    mock_integration(hass, MockModule("frontend", async_setup=setup))
