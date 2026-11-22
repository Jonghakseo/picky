# 가상 회의 0단계 스파이크

[`docs/virtual-meeting-plan.md`](../../docs/virtual-meeting-plan.md) 4절 0단계의 측정 도구다. 제품 코드가 아니다. 마이크 권한이 있는 프로세스(예: Picky가 띄운 터미널이나 agentd 아래)에서 실행한다.

```bash
mkdir -p /tmp/vmspike
swiftc -O tools/virtual-meeting-spike/echo-probe.swift -o /tmp/vmspike/echo-probe
say -v Yuna -o /tmp/vmspike/speech.aiff "안녕하세요. 오늘은 지난 분기 실적과 다음 분기 계획을 이야기해 보겠습니다. 먼저 가장 걱정되는 부분부터 말씀해 주시겠어요?"
/tmp/vmspike/echo-probe /tmp/vmspike/speech.aiff --out /tmp/vmspike/speaker
```

`echo-probe`는 소리를 내고 마이크를 연다. 사용자가 알고 있을 때만 실행한다.

- 같은 `AVAudioEngine`으로 파일을 재생하면서 마이크를 받는다. 지금 받아쓰기처럼 한 번(`plain`), 음성 처리를 켜고 한 번(`vpio`).
- 재생 전과 재생 중의 마이크 크기(dBFS)를 출력하고, 마이크가 들은 소리를 `mic-plain.wav`, `mic-vpio.wav`로 쓴다.
- 두 재생 중 크기의 차이가 음성 처리가 지운 Picky 목소리의 양이다. `vpio`의 재생 중 크기가 재생 전 크기에 가까울수록 좋다.
- `--external`을 붙이면 파일을 다른 프로세스(`afplay`)가 재생하고 엔진은 마이크만 받는다. 엔진이 내보내지 않은 소리도 지워지는지 본다.
- `--only plain|vpio`는 한쪽만 돌린다. 사람이 재생 중에 말하는 측정에 쓴다.
- 출력 장치와 입력 장치 이름을 함께 찍는다. 내장 스피커, 외장 스피커, 헤드폰에서 각각 돌리고, 그때의 시스템 음량을 적어 둔다.

남은 소리가 받아쓰기에 잡히는지는 회의 스파이크의 `probes live`로 본다. 여기서 글이 나오면 Picky가 자기 말에 끼어든다.

```bash
swiftc -O tools/meeting-spike/probes.swift -o /tmp/vmspike/probes
/tmp/vmspike/probes live /tmp/vmspike/speaker/mic-vpio.wav --fast
```

이 도구가 재지 않는 것: 내가 말하는 동안 Picky가 같이 말할 때 내 목소리가 얼마나 남는지(사람이 필요하다), 말의 끝을 찾는 데 걸리는 시간, 내 말이 끝난 뒤 첫 소리까지의 시간.
