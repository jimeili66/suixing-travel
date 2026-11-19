import json

import pytest

from backend.app import deepseek


def test_generation_endpoint_is_configurable_without_exposing_web_credentials(monkeypatch,tmp_path):
    monkeypatch.setattr(deepseek,'ROOT',tmp_path)
    (tmp_path/'.env').write_text('DEEPSEEK_API_KEY=generation-key\nDEEPSEEK_MODEL=deepseek-flash\nDEEPSEEK_BASE_URL=https://api.gitapihub.com/v1/\n'
                               'DEEPSEEK_WEB_API_KEY=web-key\nDEEPSEEK_WEB_BASE_URL=https://api.deepseek.com\nDEEPSEEK_WEB_MODEL=deepseek-flash\n',encoding='utf-8')
    for key in ('DEEPSEEK_API_KEY','DEEPSEEK_MODEL','DEEPSEEK_BASE_URL','DEEPSEEK_WEB_API_KEY','DEEPSEEK_WEB_BASE_URL','DEEPSEEK_WEB_MODEL'):
        monkeypatch.delenv(key,raising=False)
    generation=deepseek.settings()
    web=deepseek.settings(web=True)
    assert generation['DEEPSEEK_BASE_URL']=='https://api.gitapihub.com/v1'
    assert generation['DEEPSEEK_API_KEY']=='generation-key'
    assert web['DEEPSEEK_BASE_URL']=='https://api.deepseek.com'
    assert web['DEEPSEEK_API_KEY']=='web-key'
    assert 'web-key' not in json.dumps(deepseek.capability())


@pytest.mark.parametrize('endpoint',['http://api.gitapihub.com/v1','https://key:secret@api.gitapihub.com/v1',
    'https://api.gitapihub.com/v1?secret=1','https://127.0.0.1/v1','https://localhost/v1'])
def test_invalid_endpoint_fails_before_any_credential_can_be_sent(monkeypatch,tmp_path,endpoint):
    monkeypatch.setattr(deepseek,'ROOT',tmp_path)
    monkeypatch.setenv('DEEPSEEK_BASE_URL',endpoint)
    with pytest.raises(deepseek.GuideError) as error:
        deepseek.settings()
    assert error.value.code=='DEEPSEEK_ENDPOINT_INVALID'


def test_web_defaults_preserve_existing_single_provider_configuration(monkeypatch,tmp_path):
    monkeypatch.setattr(deepseek,'ROOT',tmp_path)
    for key in ('DEEPSEEK_BASE_URL','DEEPSEEK_WEB_API_KEY','DEEPSEEK_WEB_BASE_URL','DEEPSEEK_WEB_MODEL'):
        monkeypatch.delenv(key,raising=False)
    monkeypatch.setenv('DEEPSEEK_API_KEY','existing-key')
    assert deepseek.settings(web=True)==deepseek.settings()
    assert deepseek.settings()['DEEPSEEK_BASE_URL']=='https://api.deepseek.com'
