# 수집기 시험: 건 단위(limit · offset)로 끝까지 읽기(apps/console/tools/install.py 의 offset_read). 서버는 가짜 fetch 다
import importlib.util
from pathlib import Path
from urllib.parse import parse_qs, urlparse

spec = importlib.util.spec_from_file_location("install", Path(__file__).resolve().parents[2] / "apps" / "console" / "tools" / "install.py")
install = importlib.util.module_from_spec(spec)
spec.loader.exec_module(install)


def server(rows, *, total=True, has_more=False, echo=True, fail_at=None, ignore_offset=False):
    """limit · offset 을 받아 그 쪽을 주는 가짜 서버. 부른 offset 을 calls 에 남긴다"""
    calls = []

    def fetch(url):
        q = parse_qs(urlparse(url).query)
        off, lim = int(q["offset"][0]), int(q["limit"][0])
        calls.append(off)
        if fail_at is not None and off >= fail_at:
            return 500, None
        start = 0 if ignore_offset else off
        body = {"logs": rows[start:start + lim], "kind": "x"}
        if total:
            body["total"] = len(rows)
        if has_more:
            body["has_more"] = start + lim < len(rows)
        if echo:
            body["offset"] = start
        return 200, body
    return fetch, calls


ROWS = [{"id": i} for i in range(5)]


def test_reads_to_the_total_and_keeps_the_other_fields():
    fetch, calls = server(ROWS)
    st, body, left = install.offset_read(fetch, "http://x/api/logs?q=1", "logs", 2)
    assert st == 200 and body["logs"] == ROWS and body["kind"] == "x" and left is None
    assert calls == [0, 2, 4]


def test_reads_while_has_more_when_the_server_gives_no_total():
    fetch, calls = server(ROWS, total=False, has_more=True)
    _, body, left = install.offset_read(fetch, "http://x/api/logs", "logs", 2)
    assert body["logs"] == ROWS and left is None and calls == [0, 2, 4]


def test_stops_and_marks_partial_when_it_cannot_page():
    # 전체 수도 offset 도 돌려주지 않고 더 있다고만 하는 서버: 첫 쪽만 두고 전체 수는 모른다
    fetch, calls = server(ROWS, total=False, has_more=True, echo=False)
    _, body, left = install.offset_read(fetch, "http://x/api/logs", "logs", 2)
    assert body["logs"] == ROWS[:2] and left == {"kept": 2, "total": None} and calls == [0]
    # offset 을 무시하고 늘 첫 쪽을 주는 서버: 같은 줄을 거듭 모으지 않는다
    fetch, calls = server(ROWS, ignore_offset=True)
    _, body, left = install.offset_read(fetch, "http://x/api/logs", "logs", 2)
    assert body["logs"] == ROWS[:2] and left == {"kept": 2, "total": 5} and calls == [0, 2]


def test_page_limit_and_a_failed_later_page_keep_what_was_read():
    fetch, calls = server(ROWS)
    _, body, left = install.offset_read(fetch, "http://x/api/logs", "logs", 2, pages=2)
    assert body["logs"] == ROWS[:4] and left == {"kept": 4, "total": 5} and calls == [0, 2]
    fetch, _ = server(ROWS, fail_at=2)
    st, body, left = install.offset_read(fetch, "http://x/api/logs", "logs", 2)
    assert st == 200 and body["logs"] == ROWS[:2] and left == {"kept": 2, "total": 5}


def test_a_first_page_that_is_not_an_object_is_returned_as_is():
    st, body, left = install.offset_read(lambda url: (200, [1, 2]), "http://x/api/logs", "logs", 2)
    assert (st, body, left) == (200, [1, 2], None)
    st, body, left = install.offset_read(lambda url: (404, None), "http://x/api/logs", "logs", 2)
    assert (st, body, left) == (404, None, None)
