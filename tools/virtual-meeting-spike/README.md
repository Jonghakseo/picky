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

## 녹음으로 듣기 다시 돌리기 (`listen-probe`)

핸즈프리가 무엇을 들었을지를 마이크 없이 본다. 가상 회의의 마이크 트랙(`<회의 폴더>/audio/mic.m4a`)을 리스너와 같은 설정의 `SpeechAnalyzer`에 넣고, 확정 결과 전부와 글자가 없는 결과를 찍는다. 소리를 내지 않고 마이크도 열지 않는다.

```bash
swiftc -parse-as-library -O tools/virtual-meeting-spike/listen-probe.swift -o /tmp/vmspike/listen-probe
/tmp/vmspike/listen-probe "<mic.m4a>" none     # 인식기만
/tmp/vmspike/listen-probe "<mic.m4a>" high     # 음성 감지기(SpeechDetector)를 앞에 둠: low | medium | high
```

2026-11-22, 회의 `m_5479cb75d5`(핸즈프리 3분 26초, macOS 27.0.1, 내장 마이크와 스피커)의 결과. 속도 3배와 8배에서 같았다.

| 음성 감지기 | 글자 없는 확정 결과(".") | 사용자의 말 |
| --- | --- | --- |
| 없음 | 2 (실제 회의에 찍힌 두 줄과 같은 구간) | 모두 받아 적음 |
| low | 3 | "네" 한 마디가 빠짐 |
| medium (Apple 권장) | 1 | "네 아니" 두 마디가 빠짐 |
| high | 0 | "네" 한 마디가 빠짐 |

"."의 구간은 두 번 모두 상대의 문장이 끝난 시각에서 끝난다. 음성 처리가 지우고 남은 상대 목소리(-41dB 아래)를 인식기가 받아 적으려다 구두점만 낸 것이다. [`SensitivityLevel`](https://developer.apple.com/documentation/speech/speechdetector/sensitivitylevel)은 높을수록 말이 아닌 소리를 더 많이 버린다. 리스너는 Apple이 권하는 `medium`을 쓴다(사용자의 결정, 2026-11-23). `medium`에서 남는 "."은 리스너가 말로 치지 않아 버려진다. Apple은 감지기가 말이 든 소리를 버리면 받아쓰기가 나빠질 수 있다고 적었고([SpeechDetector](https://developer.apple.com/documentation/speech/speechdetector)), `high`는 그 위험이 더 크다. 이 표는 한 사람, 한 방, 한 번의 녹음이다.

같은 출력에서, 확정 결과의 구간은 말이 시작한 곳에서 시작하고(0:50.46) 확정 전 결과의 구간은 앞 확정 결과가 끝난 곳에서 시작한다(0:25.44).

