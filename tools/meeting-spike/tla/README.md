# 회의 기록 모드 TLA+ 모델

[`docs/meeting-mode-plan.md`](../../../docs/meeting-mode-plan.md) 4.7과 8.7의 검사 도구다. 제품 코드가 아니다.

```bash
tools/meeting-spike/tla/run.sh   # TLA_JAR로 tla2tools.jar 위치를 바꿀 수 있다. 결과는 /private/tmp/meeting-tla
```

각 모델은 `Fix` 상수로 두 번 돈다. `*-plan.cfg`는 기획서에 처음 적은 규칙이고 반례를 모두 모으려고 `-continue`로 돈다. `*-fixed.cfg`는 4.7의 고친 규칙이고 위반이 없어야 한다.

- `MeetingLifecycle.tla`: 녹음, 일시 정지, 앱 강제 종료와 복구, 연달아 있는 회의의 자동 기록, 삭제와 진행 중인 전사, Apple 전사의 앱 의존, 폰에서 시작한 녹음.
- `MeetingActions.tla`: 할 일을 Pickle에 맡기기(따로, 묶어서), 화면과 CLI의 동시 명령, 생성 실패, Pickle 삭제, 다시 정리.
- `MeetingEvents.tla`: Google 새로고침과 연결 해제의 경합, 일정 취소, 예약 브리핑.
- `GroqBudget.tla`, `GroqDaily.tla`: 회의와 받아쓰기가 나눠 쓰는 Groq 시간당·하루 한도.
- `CalendarListing.tla`: Hub 캘린더의 Google 일정 읽기(2026-11-05). Host가 범위마다 1분 동안 같은 읽기를 나눠 주고, 페이지가 열릴 때·범위를 바꿀 때·30초마다·다시 시도할 때 묻는다. plan은 첫 구현이다: 실패한 읽기가 같은 범위의 더 새 캐시를 지우고, 늦게 온 옛 답(실패 포함)이 새 답을 덮는다. fixed는 고친 규칙이다: 자기 캐시 항목만 지우고, 페이지는 요청 번호로 이미 적용한 답보다 옛 답을 버린다.
- `RequiredCron.tla`: Cron 필수 패키지(2026-11-05). 데몬의 확인이 Hub 설치와 같은 줄(queue)에서 읽고 고치며, 이미 설정된 LaunchAgent는 다시 설치하지 않는다(`/cron install`은 돌고 있는 데몬을 내린다). plan은 줄 밖에서 읽은 상태로 고치는 설계다. fixed는 패키지가 없는데 LaunchAgent가 남아 있으면 패키지만 설치한다. 첫 구현은 이 경우 LaunchAgent를 다시 설치했고 TLC가 찾았다. 네트워크가 결국 돌아오면 설치가 끝난다는 활성 속성도 검사한다. 사용자의 `pi`를 띄우는 LaunchAgent를 돌고 있는 job이 없을 때 `picky-pi`로 옮기는 예외(2026-11-16)는 모델에 넣지 않았다.
