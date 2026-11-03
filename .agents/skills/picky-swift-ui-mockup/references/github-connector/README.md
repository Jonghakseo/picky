# GitHub 연결 카드 시안

[GitHub 연결과 PR 지켜보기 기획서](../../../../../docs/github-connector-plan.md) 7절의 제안 목업이다. 앱에 적용한 화면이 아니다.

- 재사용: `PickyHubTheme`, `PickyHubButton`, `PickyHubInlineStatus`, `PickyHubConnectorStateLabel`, `pickyHubCard`, 통합 페이지 장면의 Notion·Google `PickyHubConnectorCard`.
- 제안: GitHub 카드 본문(상태별 안내, 일회용 코드 패널, PR 지켜보기 스위치와 지켜보는 PR 목록).
- 카드 폭은 통합 페이지의 2열 폭(콘텐츠 780pt, 간격 16pt → 382pt)이다. 통합 페이지 장면은 780pt 전체 폭이다.
- 하네스 번들에는 asset catalog가 없어서, 렌더 전에 같은 DerivedData의 Debug `Picky.app`에서 `Assets.car`를 복사해 로고를 그린다.
- 장면: 통합 페이지 배치, gh 없음, 준비 중, 준비 실패, 로그인 필요, 로그인 중, 권한 부족, 연결됨, 계정이 바뀜. 각각 dark/light, 로그인 중과 계정이 바뀜은 글자 130%를 더한다.

```bash
SKILL=.agents/skills/picky-swift-ui-mockup
bash "$SKILL/scripts/render-mockup.sh" \
  "$SKILL/references/github-connector/GitHubConnectorMockup.swift" \
  build/render-gallery/github-connector-proposal
```

정적 렌더라 스위치·버튼의 hover, 포커스, VoiceOver, 실제 로그인 흐름은 검증하지 않는다. 오프스크린에서 스위치 손잡이가 실제 창과 다르게 그려진다.

## HUD PR 칩과 팝오버

`GitHubPullRequestHUDMockup.swift`는 기획서 5.5의 HUD 시안이다. 맥락 줄은 Host의 git·PR 응답이 필요한 production `PickyConversationContextLineView` 대신 같은 토큰(`DS`, `PickyHUDTypography`, `DS.Integration.GitHub`)으로 다시 그렸고, 칩과 팝오버만 제안이다. 팝오버는 native `NSPopover`가 아니라 같은 자리에 그린 패널이라 화살표와 위치 맞춤은 실제와 다르다. `PickyAppFontScaleStore.staticScale`을 하네스에서 바꿀 수 없어 글자 130% 장면은 없다. 토큰 점검 결과(상태색, 4pt 간격, radius, 타이포 역할, 주 버튼 하나)는 소스 머리 주석과 기획서 5.5의 "디자인 점검"에 있다. 병합 방식 메뉴와 확인 상자는 정적 그림이라 메뉴 펼침과 키보드 동작은 보여 주지 않는다.

```bash
bash "$SKILL/scripts/render-mockup.sh" \
  "$SKILL/references/github-connector/GitHubPullRequestHUDMockup.swift" \
  build/render-gallery/github-pr-hud-proposal
```
