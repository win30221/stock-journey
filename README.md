# 存股退休儀表板

`main` 同時提供 GitHub Pages 本機版及 Google 登入與 D1 雲端儲存的 Cloudflare 連線版，沿用原生 JavaScript 前端。Pages 建置使用雲端模式；本機 HTML 仍以瀏覽器儲存交易、退休規劃與市場快取。直接開啟 `frontend/index.html` 即可使用；也可放到靜態網站主機。市場資料同步需要網路連線。

## 外觀設定

首頁、免登入試算與儀表板預設跟隨裝置的深淺色。點選頁首的太陽或月亮即可切換，手機版儀表板可開啟菜單，也能在「設定 → 外觀設定」選擇。偏好只保存在目前瀏覽器的同一網站，會同步到其他開啟的分頁，與帳號、交易資料和備份分開。瀏覽器封鎖本機儲存時仍可在當頁切換。

## 開發與驗證

開發與建置使用 Node.js 24。在專案根目錄執行以下指令。

```sh
npm ci
npm run build
npm test
npm run check
git diff --check
```

`frontend/app.bundle.js` 是由來源模組產生的傳統 JavaScript 腳本，供直接開啟本機網頁使用。請修改來源檔後重新建置，勿直接修改產物。兩種 Pages 建置都會依實際檔案內容產生樣式與腳本的快取版本。

## Cloudflare Pages 部署

正式網址統一為 [stock-journey.pages.dev](https://stock-journey.pages.dev/)。既有 Pages 專案從 `main` 自動部署；其他分支不自動發布預覽。D1 沿用既有資料庫。

執行 `node scripts/build-pages.cjs`，再以 `dist/` 作為部署目錄；僅發布明列的公開首頁、免登入試算頁、樣式、插圖、分享圖、搜尋引擎檔案、404 頁、最新 bundle 與公開範例 CSV。建置會清空重建 `dist/`，請勿在其中存放資料。GitHub Pages 使用 `node scripts/build-pages.cjs --local` 產生 `dist-local/`。GitHub Pages 本機版包含共用主題檔並標記 noindex。下載後也可直接開啟 `frontend/index.html`。連線版還需部署 Pages Functions 並設定 D1 與 Google Client ID。

建立專案、自動部署與資料搬移步驟見 [Cloudflare Pages 部署指南](docs/cloudflare-pages.md)。

### 免登入退休金試算

[公開試算頁](https://stock-journey.pages.dev/retirement-calculator/) 可直接開啟。用年齡、資產、每月投入與生活費估算退休年齡，也可調整報酬、通膨、股息、提領上限和固定收入。範例數值只供示範。輸入不寫入網址、本機儲存或帳號，也不會帶入登入版。

### 公開首頁與搜尋

Cloudflare 首頁直接提供繁體中文 HTML，登入後沿用原儀表板與 `#budget` 等書籤。公開內容在 `frontend/public/`，請透過 `node scripts/build-pages.cjs` 建置。Google Search Console 驗證方式與 Sitemap 提交步驟見[部署指南](docs/cloudflare-pages.md#google-search-console)。

## 程式結構

- `frontend/`：所有瀏覽器來源與靜態資源。
- `backend/server/`、`backend/migrations/`：API、登入與 D1 SQL。
- `functions/`：Cloudflare Pages 路由轉接。

- `frontend/app.js` 啟動 `frontend/js/app/dashboard.js`。後者協調畫面、事件、資料載入與市場同步。
- `frontend/js/app/` 包含設定 store、投資摘要、可取消的 CSV 匯入流程與股票搜尋。
- `frontend/js/domain/`：投資、配息、退休、趨勢及匯入驗證邏輯。
- `frontend/js/components/`：對話框、確認視窗與提示元件。
- `frontend/js/services/`、`frontend/js/repositories/`、`frontend/js/lib/`：市場 API、本機資料存取與共用工具。
- `tests/`、`tests/support/`：單元與整合回歸測試，以及隔離的測試環境。

市場同步可取消；清除或還原資料會等待進行中的寫入結束。設定儲存採用輸入當下的值並依序寫入，避免切換頁面、重試或載入中的舊資料覆蓋新值。

趨勢歷史依資料版本快取，游標移動沿用已計算的結果。配息試算會檢查歷史資料涵蓋範圍，資料不足時顯示提示。

## 後續開發

人員與 AI agent 請先讀 [AGENTS.md](AGENTS.md)，再讀 [開發與 Next.js 遷移指南](docs/development-guide.md)。指南記錄模組責任、設定／摘要介面、資料相容性、遷移步驟及尚待改寫的瀏覽器生命週期。

目前已整理可供 React／Next.js 沿用的核心，畫面仍使用原生 JavaScript，尚未安裝或切換至 Next.js。

## 驗證範圍

自動測試涵蓋市場資料修訂、同步取消、清除與還原、設定儲存競爭、交易驗證、鍵盤互動、趨勢快取，以及原生模組與靜態產物。`npm run test:browser` 會建置兩種模式，以 Chromium 操作預算、交易、還原與帳號狀態。首次使用可執行 `npx playwright-core install chromium --only-shell`，或以 `CHROME_PATH` 指向現有 Chrome。測試使用獨立瀏覽器環境與模擬行情、帳號資料。

## 股票分割與比較

市場同步會一併查詢已知的分割、反分割與面額變更，調整持股股數、平均成本、市值、損益、資產走勢及股息推估；原始交易與每日 OHLC 不變。舊資料首次開啟需完成一次市場同步。分割資料失敗或比例不明時會顯示提示，退休試算等待資料補齊。

側欄「額外工具 → 股票比較」支援用代號或名稱加入 2～5 檔股票／ETF，再選日期比較從 0% 開始的累積價格漲跌幅或含息總報酬。圖內浮動 tooltip 支援滑鼠、手機點按和鍵盤左右鍵；Home／End 跳至起訖日，Escape 關閉提示。也提供區間摘要和每日數據表。比較清單與查詢快取僅保留於本次開啟，不改變持股紀錄。

比較已調整來源提供的分割事件，預設為不含股息的價格漲跌幅，提供「計入現金股息再投入」及「計入配股」兩個可獨立開關的按鈕，可選純股價、只含現金再投入、只含配股或兩者皆含。現金股息假設於除息日按收盤價買入小數股；配股於各自除權日增加股數（股票股利每 10 元換算 1 股）。這是模擬報酬，並非實際發放日交易；不含減資、稅費與交易費用。除息日缺價或股利日期不足時，會提示無法計算。分割倍率由前後參考價校驗推得，無法確認時不繼續比較。反分割零股以小數等值股數估算，尚未計入實際零股現金結算。若曾人工以「配股」補入分割股數，請先核對紀錄，避免重複調整。
