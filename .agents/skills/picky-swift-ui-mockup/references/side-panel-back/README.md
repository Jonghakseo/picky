# 사이드 패널 뒤로 가기 (production 렌더)

제안 목업이 아니라 production 렌더다. 실제 `PickyReportSidePanelController`로 작업 과정 열기 → 작업 과정에서 도구 호출 열기 → 뒤로 순서를 밟고, 각 단계의 `PickyReportSidePanelRootView`를 그린다. 세션 데이터만 픽스처다. 원문 읽기는 하지 않으므로 호출 상세에는 '원문 불러오는 중'과 세션 미리보기가 보인다.

```bash
SKILL=.agents/skills/picky-swift-ui-mockup
bash "$SKILL/scripts/render-mockup.sh" \
  "$SKILL/references/side-panel-back/SidePanelBackRender.swift" build/render-gallery/side-panel-back
```

정적 렌더라 hover 도움말, `⌘[`, 스크롤 위치 복원, 애니메이션은 확인하지 않는다. 경로 동작은 `PickySessionProjectionV2ApplicationTests`의 `callOpenedFromTheWorkProcessGoesBackToItAndACallFromTheConversationStartsANewPath`가 확인한다.
