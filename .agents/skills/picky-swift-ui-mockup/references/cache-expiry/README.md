# 캐시 만료 압축 안내 (제안 목업)

오래 쉬었던 피클을 다시 열었을 때 컴포저 위에 "캐시가 만료됐어요" 안내와 압축 버튼을 띄우는 제안안이다. 앱에는 적용되지 않았다.

- A안 카드형: `PickyRuntimeRecoveryBanner`와 같은 자리·inset·notice 톤. 버튼은 `PickyQuestionPrimaryButtonStyle`(압축)과 `PickyQuestionSecondaryButtonStyle`(그대로 계속).
- B안 한 줄형: 헤더 컨텍스트 팝오버의 압축 칩과 같은 모양, ×로 이번 공백 동안 숨김.
- production 재사용: `PickyHeaderSessionMetaPill`(컨텍스트 %), `PickyCompactCompletionBubbleView`(압축 완료), `PickyConversationComposerView`.
- 표시 조건(제안): 응답 중이 아니고, 마지막 모델 요청 후 경과 시간이 그 모델의 캐시 수명(Anthropic 기본 5분, 1시간 TTL을 쓴 세션은 1시간, OpenAI GPT-5.6+ 기본 30분)을 넘었고, 컨텍스트가 일정 크기 이상일 때.

재현:

```bash
SKILL=.agents/skills/picky-swift-ui-mockup
OUT=build/render-gallery/cache-expiry-compact-proposal
bash "$SKILL/scripts/render-mockup.sh" "$SKILL/references/cache-expiry/CacheExpiryCompactMockup.swift" "$OUT"
python3 "$SKILL/scripts/make-gallery.py" "$OUT" --title "캐시 만료 압축 안내 시안"
```

정적 렌더라 hover, 버튼 동작, 실제 만료 판정은 검증하지 않는다.
