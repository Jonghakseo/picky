# 권한 끌어다 놓기 POC

Picky 온보딩에서 시스템 설정 목록으로 앱을 끌어다 놓아 권한을 받는 흐름을 확인하는 별도 앱입니다. Picky와 번들 ID(`com.jonghakseo.picky.dragpoc`)와 이름(`Picky Drag POC`)이 달라 Picky의 권한을 건드리지 않습니다.

```sh
PICKY_POC_IDENTITY="Apple Development: ..." tools/permission-drag-poc/build.sh
open "build/permission-drag-poc/Picky Drag POC.app"
```

서명 identity를 주지 않으면 ad-hoc으로 서명하며, 이때는 다시 빌드할 때마다 권한을 새로 받아야 합니다. 동작 기록은 `~/Library/Logs/PickyDragPOC.log`에 남습니다.

| 실행 인자 | 용도 |
| --- | --- |
| `--probe-all` | 마이크와 음성 인식 페이지에서도 끌어다 놓기를 시험 |
| `--hide-settings-window` | 시스템 설정 창을 못 찾을 때의 대체 안내 |
| `--probe-screen` | 화면 녹화 허용을 감지하는 방법들을 1초마다 비교 기록 |
| `-autostart screenRecording` | 클릭 없이 안내 시작 |
| `-display 2` | 세 번째 모니터에 창 열기 |
