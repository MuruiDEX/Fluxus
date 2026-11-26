"""The worker image's health command needs neither a database nor an HTTP port."""

import os
import sys
import time

import pytest

from app.execution import worker


@pytest.mark.parametrize("age, expected_code", [(None, 1), (5, 0), (90, 1)])
def test_worker_healthcheck_uses_heartbeat_only(tmp_path, monkeypatch, age, expected_code):
    heartbeat = tmp_path / "heartbeat"
    if age is not None:
        heartbeat.touch()
        timestamp = time.time() - age
        os.utime(heartbeat, (timestamp, timestamp))
    monkeypatch.setattr(worker, "HEARTBEAT_FILE", heartbeat)
    monkeypatch.setattr(sys, "argv", ["worker", "--healthcheck"])
    with pytest.raises(SystemExit) as result:
        worker.main()
    assert result.value.code == expected_code
