import importlib.util
import json
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('radar_container_server', Path(__file__).parents[1] / 'server.py')
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)

def test_runtime_config_filters_disabled_and_preserves_settings(tmp_path):
    app=tmp_path/'app';app.mkdir()
    base={'sitemaps':{'old':{'index':'https://example.com/old.xml'}},'x_accounts':{},'topics':{'video':'video'},'usecases':{'per_day':5}}
    (app/'config.json').write_text(json.dumps(base))
    sources={'sitemaps':{'old':{'index':'https://example.com/old.xml','enabled':True},'off':{'index':'https://example.com/off.xml','enabled':False},'new':{'index':'https://example.com/new.xml','enabled':True}},'x_accounts':{'labs':['OpenAI'],'bloggers':[]}}
    with patch.object(server,'APP',app),patch.object(server,'WORK',tmp_path/'work'):
        result=json.loads(server.runtime_config(sources).read_text())
    assert set(result['sitemaps'])=={'old','new'}
    assert 'snapshot_key' not in result['sitemaps']['old']
    assert result['sitemaps']['new']['snapshot_key'].startswith('new-')
    assert result['topics']==base['topics']
    assert result['x_accounts']==sources['x_accounts']
    assert json.loads((app/'config.json').read_text())==base

def test_private_sitemap_hosts_are_rejected(monkeypatch):
    from radar import sitemaps
    monkeypatch.setattr(sitemaps.socket,'getaddrinfo',lambda *a,**kw:[(2,1,6,'',('127.0.0.1',443))])
    import pytest
    with pytest.raises(ValueError,match='private'):sitemaps.public_url('https://example.com/sitemap.xml')
    with pytest.raises(ValueError):sitemaps.public_url('http://example.com/sitemap.xml')
    with pytest.raises(ValueError):sitemaps.public_url('https://user:password@example.com/sitemap.xml')
