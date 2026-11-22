# 가상 회의 대화 루프의 TLA+ 모델

`VirtualTalk.tla`는 가상 회의 하나에서 앱의 말 기계, Host의 회의 서비스, 그 사이의 두 메시지 큐를 옮긴 것이다. 제품 코드가 아니다. 규칙과 불변식의 뜻은 [`docs/virtual-meeting-implementation.md`](../../../docs/virtual-meeting-implementation.md) 3절에 있다.

```bash
tools/virtual-meeting/tla/run.sh            # 세 모드 × 상대가 여는지 × 여섯 불변식, 약 1분 30초
TLA_MODES=full tools/virtual-meeting/tla/run.sh
```

Java 11 이상과 `~/.cache/tla/tla2tools-1.7.4.jar`가 필요하다(`TLA_JAR`로 바꿀 수 있다). 출력은 `/private/tmp/virtual-talk-tla`에 남고, 반례의 동작 순서는 그 `.out` 파일의 `State N: <동작` 줄이다.

| 모드 | 뜻 | 결과 (2026-11-22) |
| --- | --- | --- |
| `draft` | 첫 설계: 답의 문장에 턴 번호가 없고, 일시정지해도 답을 계속 쓰고, 끝내기 뒤에는 보고를 받지 않고, 다시 시작이 답을 시작하지 않는다 | `NoStaleSpeech`, `NoUnanswered`, `HeardIsWritten` 위반 |
| `tagged` | 문장에 턴 번호, 일시정지가 답을 멈춤, 캡처가 끝났다고 할 때까지 보고를 받음 | `NoUnanswered` 위반 |
| `full` | `tagged`에 더해, 다시 시작과 이어서 대화가 답 없는 마지막 발화에 답함 | 여섯 불변식 모두 통과 |

상한은 `VirtualTalk.cfg`에 있다(턴 2, 문장 2, 일시정지 1, 이어서 대화 1, 앱 죽음 1, 큐 4). 서비스나 말 기계의 전이를 바꾸면 모델의 같은 동작을 함께 바꾸고 다시 돌린다.
