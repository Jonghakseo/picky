# 가상 회의 대화 루프의 TLA+ 모델

`VirtualTalk.tla`는 가상 회의 하나에서 앱의 말 기계, Host의 회의 서비스, 그 사이의 두 메시지 큐를 옮긴 것이다. 제품 코드가 아니다. 규칙과 불변식의 뜻은 [`docs/virtual-meeting-implementation.md`](../../../docs/virtual-meeting-implementation.md) 3절에 있다.

```bash
tools/virtual-meeting/tla/run.sh            # 다섯 모드 × 상대가 여는지 × 여섯 불변식, 약 12분 (4 workers)
TLA_MODES=full tools/virtual-meeting/tla/run.sh
```

Java 11 이상과 `~/.cache/tla/tla2tools-1.7.4.jar`가 필요하다(`TLA_JAR`로 바꿀 수 있다). 출력은 `/private/tmp/virtual-talk-tla`에 남고, 반례의 동작 순서는 그 `.out` 파일의 `State N: <동작` 줄이다.

| 모드 | 뜻 | 결과 (2026-11-22, 셀프힐링 2사이클 뒤) |
| --- | --- | --- |
| `draft` | 첫 설계: 답의 문장에 턴 번호가 없고, 일시정지해도 답을 계속 쓰고, 끝내기 뒤에는 보고를 받지 않고, 다시 시작이 답을 시작하지 않는다 | `NoStaleSpeech`, `NoUnanswered`, `HeardIsWritten`, `TranscriptInOrder` 위반 |
| `tagged` | 문장에 턴 번호, 일시정지가 답을 멈춤, 캡처가 끝났다고 할 때까지 보고를 받음 | `NoUnanswered`, `TranscriptInOrder` 위반 |
| `settled` | `tagged`에 더해, 다시 시작과 이어서 대화가 답 없는 마지막 발화에 답하고 상대가 여는 회의에서 전사가 비어 있으면 여는 말(턴 0)을 다시 청함. 앱은 듣는 중에 멈추기나 끝내기를 받으면 듣던 말을 마무리해 발화로 먼저 내보냄(셀프힐링 1사이클). 다시 시작은 앱의 턴을 Host가 준 턴으로 맞춤 | `NoStuckWaiting`, `NoUnanswered`, `TranscriptInOrder` 위반 |
| `turned` | `settled`에 더해, 앱의 턴이 Host가 준 턴보다 크면 자기 턴을 지키고 그 답을 기다림(셀프힐링 2사이클) | `NoStuckWaiting`만 위반(아래) |
| `full` | `turned`에 더해, 앱이 처리한 시작과 다시 시작을 보고하고(`started`, `resumed`), Host는 답이 있는 시작이나 다시 시작을 보낸 뒤 그 보고가 올 때까지 `cancel`을 버림. 일시정지, 끝내기, 워커 교체, 캡처의 끝이 기다림을 품(셀프힐링 2사이클) | 여섯 불변식 모두 통과 (opens=TRUE 2,279,999 / FALSE 334,797 상태) |

`settled`의 반례(`NoUnanswered`, opens=FALSE): 듣는 중에 멈추기 → Host가 `paused` → 화면이 Host 상태를 보고 다시 시작 버튼을 켜서 사용자가 누름 → Host가 `resumeReq`(턴 0)를 보냄 → 앱이 멈추며 듣던 말을 턴 1 발화로 내보냄 → Host가 턴 1의 답을 시작 → 앱이 `resumeReq`를 받아 턴을 0으로 되돌림 → 턴 1의 답(여기서는 실패 알림)을 버리고 듣는 중이 되어 질문이 답 없이 남는다. 같은 되돌림 때문에 다음 발화도 다시 턴 1이 되어 전사에 턴 1이 둘이 된다(`TranscriptInOrder`). `tagged`에서도 멈추기 요청이 오가는 사이에 사용자가 말하면 같은 일이 생긴다. 앱이 `resume`과 이어서 대화의 `start`에서 Host의 턴보다 큰 자기 턴을 지키고 `thinking`으로 가면 사라진다. Host는 바꾸지 않았다: 늦게 닿은 발화는 `recording`에서 평소처럼 답을 시작한다.

`turned`의 반례(`NoStuckWaiting`, opens=FALSE. opens=TRUE에서는 여는 말인 턴 0으로 같은 순서): 상대가 턴 1의 답을 말하는 중에 멈추기 → Host가 `paused` → 곧바로 다시 시작 → Host가 턴 1의 답을 새로 시작하고 `resumeReq`(턴 1, 답 있음)를 보냄 → 앱은 아직 멈추기 요청을 받기 전이라 사용자가 끼어들면 잘린 문장과 턴 1의 `cancel`을 보냄 → Host는 그 `cancel`로 방금 다시 시작한 턴 1의 답을 멈춤 → 앱은 `resumeReq`로 턴 1의 답을 기다리며 `thinking`에 남는다. `cancel`이 턴 번호만 달아서, 다시 시작 전의 답과 뒤의 답을 Host가 구분하지 못한다. 앱이 멈추기 요청을 받기 전(메시지가 오가는 몇 밀리초)에 다시 시작과 끼어들기가 모두 일어나야 한다. `full`은 계약을 바꾸지 않고 고친다: 앱은 이미 `resumed`와 `started`를 보고하고, 한 연결은 순서를 지키므로 그 보고보다 먼저 온 `cancel`은 다시 시작 전의 답을 가리킨다. Host는 그것을 버린다(`HReported`, `hAwait`). 모델은 다시 시작이 한 번이라 보고를 종류별로 세는 것(앞선 다시 시작의 `resumed`가 늦게 닿는 경우)은 Host 테스트가 본다. 모델은 앱의 보고가 그 전에 보낸 엔진의 메시지(잘린 문장, `cancel`) 뒤에 Host에 닿는다고 둔다. `PickyMeetingCoordinator`는 `resumed`를 엔진 메시지 줄(`conversationReports`)을 기다리지 않고 보내므로, 앞선 메시지가 아직 줄에 있으면 이 순서가 어긋날 수 있다(멈추기의 `paused`는 그 줄을 기다린다).

`NoUnanswered`는 "상대가 여는 회의가 녹음 중이고 앱이 듣는 중이면 전사가 비어 있지 않거나 여는 말이 실패했다"도 본다. 여는 말의 실패는 `aErr`(0이 "없음")로 구분되지 않아 유령 변수 `oErr`를 둔다. 여는 말을 다시 청하지 않던 규칙에서는 `full opens=TRUE`가 이 조건으로 깨진다: 첫 말 전에 앱이 죽고(`UCrash`) 이어서 대화하면 아무도 말하지 않은 채 듣는 중이 된다.

상한은 `VirtualTalk.cfg`에 있다(턴 2, 문장 2, 일시정지 1, 다시 시작 1, 이어서 대화 1, 앱 죽음 1, 큐 4). 다시 시작은 Host가 `paused`인 동안 누를 수 있다(앱이 아직 멈추는 중이어도). 서비스나 말 기계의 전이를 바꾸면 모델의 같은 동작을 함께 바꾸고 다시 돌린다.
