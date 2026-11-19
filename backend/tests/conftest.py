"""Tests must never depend on the user's private provider configuration."""
import pytest

from backend.app import deepseek


@pytest.fixture(autouse=True)
def isolated_ai_configuration(monkeypatch,tmp_path):
    monkeypatch.setenv('AMAP_WEBSERVICE_KEY','')
    monkeypatch.setattr(deepseek,'ROOT',tmp_path/'private-ai-config')
    for key in ('DEEPSEEK_BASE_URL','DEEPSEEK_WEB_API_KEY','DEEPSEEK_WEB_BASE_URL','DEEPSEEK_WEB_MODEL'):
        monkeypatch.delenv(key,raising=False)
