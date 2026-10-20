# AX 기기 제어 PoC

[`docs/device-control-plan.md`](../../docs/device-control-plan.md) 2절의 측정에 쓴 도구다. 제품 코드가 아니고,
손쉬운 사용 권한이 있는 프로세스(예: Picky가 띄운 터미널·agentd 아래)에서 실행해야 한다.

```bash
mkdir -p /tmp/axpoc
swiftc -O tools/ax-control-poc/ax-snapshot.swift -o /tmp/axpoc/ax-snapshot
swiftc -O tools/ax-control-poc/ax-act.swift -o /tmp/axpoc/ax-act
swiftc -O tools/ax-control-poc/fixture-app.swift -o /tmp/axpoc/fixture
```

- `ax-snapshot <bundle-id> | --pid <pid> [--print] [--menu]`: 읽기 전용 스냅샷과 통계(노드 수, 시간, 라벨 있는 조작 요소, 텍스트 입력). `--enable-web`은 대상 앱의 `AXEnhancedUserInterface`/`AXManualAccessibility`를 켜고 끄지 않는다. 사용자 앱에 썼다면 직접 되돌린다.
- `fixture <fixture.html 절대 경로>`: 스스로 활성화하지 않는 테스트 앱. 네이티브 창과 WKWebView 창을 띄우고 상태가 바뀔 때마다 한 줄씩 출력한다.
- `ax-act <pid> <step>...`: AX로 조작하고 단계마다 맨 앞 앱, 마우스 위치, HID 유휴 시간을 전후로 기록한다. 단계 문법은 파일 머리 주석에 있다. `role`을 `창제목일부/role`로 쓰면 창 범위를 좁힌다.

사용자 앱에는 `ax-snapshot`만 쓰고, `ax-act`는 픽스처나 임시 프로필 브라우저에만 쓴다.
