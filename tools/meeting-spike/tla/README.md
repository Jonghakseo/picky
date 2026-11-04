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
