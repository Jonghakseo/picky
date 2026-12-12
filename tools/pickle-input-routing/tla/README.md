# 자동 전달 규칙의 TLA+ 모델

`PickleInputRoute.tla`는 작업 중인 피클에 보낸 메시지의 자동 전달(`agentd/src/application/pickle-input-router.ts`,
`SessionQueueCommandService.takeQueuedSteers`)과 Pi 1.6.0의 두 큐(1.10.0에서 다시 확인)를 옮긴 것이다. 제품 코드가 아니다. 규칙의 뜻은
[`docs/pickle-input-routing.md`](../../../docs/pickle-input-routing.md)에 있다.

```bash
tools/pickle-input-routing/tla/run.sh                    # 여섯 경우 × 여덟 불변식, 약 6분 (8 workers)
TLA_CASES=built tools/pickle-input-routing/tla/run.sh    # 구현된 규칙만, 약 1분
```

Java 11 이상과 `~/.cache/tla/tla2tools-1.7.4.jar`가 필요하다(`TLA_JAR`로 바꿀 수 있다). 출력은
`/private/tmp/pickle-input-route-tla`에 남고, 반례의 동작 순서는 그 `.out` 파일의 `State N: <동작` 줄이다.

| 경우 | 뜻 | 결과 (2026-12-05, 메시지 2개, N=2, 시간 5) |
| --- | --- | --- |
| `plan` | 첫 기획: 판단 모델이 본 상태에 판단을 적용하고, 판단이 도착한 순서로 적용하고, 그 순간 N 이상 돈 도구만 끊는다 | `OrderKept`, `BoundedWait`, `NoKillShortBatch`, `NoRunAfterStop` 위반 |
| `deadline` | 적용 순간의 상태를 보고, 마감이 달린 steer로 넣는다. 끊을 때 큐는 그대로 둔다 | `NoDuplicate`, `OrderKept` 위반 |
| `built` | 구현된 규칙: 끊기 전에 큐의 steer를 꺼내 순서대로 다시 보낸다 | 여덟 불변식 모두 통과 (2,389,500 상태) |
| `built-unordered` | `built`에서 보낸 순서대로 적용하는 규칙을 뺌 | `OrderKept`, `BoundedWait` 위반 |
| `built-stop-keeps` | `built`에서 정지 버튼이 아직 적용 안 된 메시지를 취소하는 규칙을 뺌 | `NoRunAfterStop` 위반 |
| `built-followup-skips` | `built`에서 사용자의 후속 요청이 판단을 기다리는 앞선 메시지 뒤에 줄 서는 규칙을 뺌 | `OrderKept` 위반 |

2026-12-05: 자동 전달이 후속 요청(`queue`)을 고르지 않게 바꿨다. 후속 요청은 사용자가 고른 것(`UserFollowUp`)만 있다.
처음에는 판단 없이 바로 후속 큐에 넣었는데, `built`에서 `OrderKept`가 깨졌다: 판단을 기다리는 steer 1 뒤에 사용자가 후속
요청 2를 보내고, 판단이 오기 전에 턴이 끝나 2를 먼저 읽는다. 그래서 라우터의 `followUp`은 판단을 기다리는 앞선 메시지가
있으면 그 뒤에 줄을 서고(`FOLLOWUP_WAITS`), 없으면 바로 넣는다. 그 결과가 위 표의 `built`(2,389,500 상태)와
`built-followup-skips`(줄을 서지 않는 경우, `OrderKept` 위반)다. 표의 다른 줄도 이 날 다시 돌렸다. 아래 상한을 키운 결과는
바꾸기 전에 돌린 것이다.

반례 요약:

- `plan` `NoKillShortBatch`: 답을 쓰는 중에 보낸 메시지의 판단이 오는 사이 도구가 시작된다. 옛 상태(답 쓰는 중)를 믿고
  방금 시작한 도구를 끊는다.
- `plan` `OrderKept`: 메시지 1의 판단이 2보다 늦게 와서 2가 먼저 큐에 들어간다.
- `plan` `BoundedWait`: 짧게 돈 도구라 steer로 넣었는데 그 도구가 오래 돈다. 메시지는 끝까지 기다린다.
- `plan` `NoRunAfterStop`: 판단을 기다리는 메시지가 있을 때 정지를 누른다. 판단이 도착해 멈춘 피클에서 새 턴이 시작된다.
- `deadline` `NoDuplicate`: 마감이 지나 턴을 끊는데 메시지가 큐에 남아 있다. 끊긴 턴이 도구 묶음을 끝내며 그 메시지를
  가져가고, 이어서 같은 메시지로 새 턴을 시작한다.
- `deadline` `OrderKept`: 답을 쓰는 중에 끊으면 먼저 보낸 steer가 큐에 남는다. 새 턴은 나중 메시지로 시작한 뒤 그 steer를
  읽는다.

`BoundedWait`는 "곧 읽혀야 하는 메시지는 N, 그리고 자기보다 먼저 보낸 steer 하나마다 N을 더한 시간 안에 읽힌다"다. 다시
보낸 앞선 steer가 새 턴을 시작하고, 그 턴의 첫 도구 묶음이 자기 N을 새로 갖기 때문이다(다시 보내는 두 호출 사이에 도구가
시작돼야 한다). 묶음의 N을 지키는 것(`NoKillShortBatch`)과 맞바꾼 값이다.

상한을 키운 결과: N=3, 시간 7에서 `built`는 여덟 불변식을 모두 통과한다(15,754,402 상태, `TLA_N=3 TLA_MAX_T=7`).
메시지 3개(`TLA_K=3 TLA_N=1 TLA_MAX_T=2`, 10,567,758 상태)에서는 `OrderKept`만 깨지고 나머지 일곱은 통과한다. 반례: steer 1과
곧 읽혀야 하는 2가 큐에 있고, 3은 사용자가 고른 후속 요청으로 대기한다. 마감이 지나 1과 2를 꺼내 턴을 끊고 1을 다시 보내 새 턴을
시작했는데, 2를 다시 보내기 전에 그 턴이 답을 끝내 버려 후속 요청 3을 가져간다. 3이 2보다 먼저 읽힌다. 다시 보내는 두
호출 사이(밀리초)에 모델의 답 하나가 통째로 끝나야 하므로 고치지 않고 알려진 한계로 둔다.

모델이 보지 않는 것: 정지 버튼은 진행 중인 "끊고 전달"이 끝난 뒤에 한 번에 일어난다고 둔다(앱이 큐를 읽는 시점과
데몬이 멈추는 시점 사이의 틈은 문서의 알려진 한계). 압축 중인 턴, 판단의 시간 제한, 멈춤 신호를 무시하는 도구, 라우터를
거치지 않는 입력(`picky pickle-steer`)도 없다. 상한은 `run.sh`의 `TLA_K`, `TLA_N`, `TLA_MAX_T`로 바꾼다. 라우터나 큐
회수의 규칙을 바꾸면 모델의 같은 동작을 함께 바꾸고 다시 돌린다.
