# GitHub 연결 카드 시안

[GitHub 연결과 PR 따라가기 기획서](../../../../../docs/github-connector-plan.md) 7절의 제안 목업이다. 앱에 적용한 화면이 아니다.

- 재사용: `PickyHubTheme`, `PickyHubButton`, `PickyHubInlineStatus`, `PickyHubConnectorStateLabel`, `pickyHubCard`, 통합 페이지 장면의 Notion·Google `PickyHubConnectorCard`.
- 제안: GitHub 카드 본문(상태별 안내, 일회용 코드 패널, PR 따라가기 스위치와 따라가는 PR 목록).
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

## PR 대응 방식 커스텀 시안

`GitHubResponseStyleMockup.swift`는 PR 새 활동을 Pickle에 맡길 때 보내는 지시를 사용자가 쓰는 "대응 방식"으로 바꾸는 제안 목업이다. 앱에 적용한 화면이 아니다. 지금은 Picky가 붙이는 머리글(PR, 들어온 활동 수, CI 작업, 링크)에 모드별 고정 문장 한 줄과 고정 경계 문장이 이어진다(`agentd/src/host/github/pr-handoff-message.ts`). 제안은 머리글은 계속 Picky가 붙이고, 사용자는 어떻게 대응할지만 쓴다. 두 모드는 현재 문장(경계 문장 포함)을 그대로 실은 내장 방식 두 개가 되어 고치거나 기본값으로 되돌릴 수 있고, 직접 만든 방식을 더할 수 있다.

장면(각각 dark/light, 1·2·4는 영어를 더하고 4는 한국어 dark 글자 130%를 더한다. 23개 PNG):

| 장면 | 내용 |
|---|---|
| 00a, 00b | 비교용 현재 화면. production `PickyGithubPopoverContent`를 같은 PR 값으로 그렸다 |
| 1 | 통합 > GitHub 카드. 스위치 아래, 따라가는 PR 위에 "대응 방식" 구역(행 셋, 기본 표시, 한 줄 미리보기, 편집, 추가 버튼) |
| 2 | 알아서 대응 편집 모달. 이름, 지시, 기본값으로 되돌리기, 기본으로 쓰기 체크, "Pickle이 받는 메시지" 미리보기(머리글은 흐리게, 구분선 아래가 지시. 작은 이름표 없음) |
| 3 | 새 방식 CI만 고치기 모달. 되돌리기 없음, 삭제 있음 |
| 4 | PR 팝오버, 자동관리 켬. 메뉴형 선택, 고른 지시 한 줄과 편집 링크, 이 PR에만 덧붙일 말 |
| 5 | 새 활동 박스의 맡기기 분할 버튼과 열린 방식 메뉴(정적 패널) |
| 6 | "직접 써서 맡기기…" 뒤 펼쳐진 박스. 기본 방식 문장이 채워진 여러 줄 필드 |

- 재사용: `PickyHubTheme`, `PickyHubButton`, `PickyHubBadgePill`, `PickyHubModalHeader`, `pickyHubInputChrome`, `pickyHubCard`, `PickyHubConnectorStateLabel`, `PickyHubGithubFollowedRow.make`, `PickyGithubCardPresentation`, `PickyGithubPopoverPresentation`, `DS`, `PickyHUDTypography`. 바뀌지 않는 문구는 `L10n`으로 production 번역을 읽는다.
- 새로 그림: 카드 본문과 대응 방식 구역, 편집 모달 본문, 팝오버의 활동 박스와 자동관리 구역. 카드와 팝오버 본문은 production 뷰가 그 사이에 끼울 자리를 주지 않거나(`PickyHubGithubCardContent`) 구역이 private이라(`PickyGithubPopoverContent`) 다시 그렸고, 바뀌지 않는 부분은 production 그리기를 따랐다.
- 요약 값은 `PickyTests/PickyGithubPullRequestFixtures.swift`를 그대로 옮겼다. 하네스가 렌더러와 가짜 클라이언트만 함께 컴파일해서 그 파일을 링크할 수 없다.
- 글자 130%는 `PickyAppFontScaleStore`에 임시 설정 파일을 주고 `setScale`로 바꿨다(production 팝오버 갤러리 테스트와 같은 방식). 사용자의 설정은 읽거나 쓰지 않는다.
- 정적 렌더의 한계: 입력 필드는 production 입력 틀 안의 정적 텍스트라 커서와 IME가 없다. 팝오버의 메뉴형 선택과 분할 버튼 메뉴는 NSMenu를 오프스크린에서 그릴 수 없어 정적 패널과 알약으로 그렸다. 모달은 진입 애니메이션과 그림자를 뺐다(오프스크린 그림자가 모달 안쪽에 번졌다). 알약·캡슐 테두리 양 끝의 짧은 세로 선은 이 하네스의 렌더 흔적이며 production 팝오버(00a, 00b)에도 같다.
- 문구 확인 거리: production 문구 `hud.github.pr.event.handOff.caption`과 `hud.github.pr.follow.mode.act.detail`은 "병합·PR 닫기는 하지 않도록 지시해요"라고 말한다. 경계 문장이 방식마다 고칠 수 있는 본문이 되면 이 문장은 더는 보장할 수 없다. 장면 5는 그 자리에 "물어보고 대응 방식으로 맡겨요."를 썼다.

```bash
bash "$SKILL/scripts/render-mockup.sh" \
  "$SKILL/references/github-connector/GitHubResponseStyleMockup.swift" \
  build/render-gallery/github-response-style-proposal
python3 "$SKILL/scripts/make-gallery.py" build/render-gallery/github-response-style-proposal \
  --title "PR 대응 방식 커스텀 시안"
```
