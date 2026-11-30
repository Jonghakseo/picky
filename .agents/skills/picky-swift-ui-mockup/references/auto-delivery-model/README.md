# 자동 전달 판단 모델 설정 시안

설정 > 모델 카드의 "백그라운드 작업"에 "메시지 자동 전달" 모델 행을 더하는 제안 목업이다. 앱에 적용한 화면이 아니다. 공통 절차는 [목업 런북](../../../../../runbook/swift-ui-mockup.md)을 따른다.

```bash
SKILL=.agents/skills/picky-swift-ui-mockup
bash "$SKILL/scripts/render-mockup.sh" \
  "$SKILL/references/auto-delivery-model/AutoDeliveryModelMockup.swift" build/render-gallery/auto-delivery-model
```

- 재사용: `PickyHubSettingsCard`, `PickyHubSettingsSubheading`, `PickyHubSettingsRow`, `PickyHubMenuPicker`, `pickySwitch(.hub)`, `PickyHubSettingsDetails`. 기존 네 행은 현재 번역 문구 그대로다.
- 새로 그린 것: "메시지 자동 전달" 행과 설명. 모델 목록은 고정 fixture다.
- 장면: 지금, 제안(기본값), 제안(모델 직접 선택), 좁은 창, 각 dark/light와 제안 기본값의 글자 130%. 9장.
- 메뉴를 펼친 모습, 키보드·호버, 실제 설정 저장은 보여 주지 않는다.
