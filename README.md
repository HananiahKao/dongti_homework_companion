# 懂題 Dongti — 作業理解陪伴助手

學生卡在題目看不懂時，陪伴式拆解題意、分層給提示、檢查推理的網站。純前端（可部署在 GitHub Pages），繁體中文，手機優先。

## 功能

- 貼上文字、直接輸入，或拍照上傳（手機瀏覽器可直接開相機）
- 拍照用 [Tesseract.js](https://github.com/naptha/tesseract.js) 在瀏覽器端做中英文 OCR，辨識後可編輯，信心值低的字會標示出來提醒確認
- AI 拆解題目：題目在問什麼 / 已知條件 / 需要求出什麼，小題間的關係
- 分層提示（淺 → 深），可隨時「換白話說明」「查看相關觀念」「直接看解答」
- 可提交自己的想法，AI 指出對的地方與需要重新檢查的地方（附理由）
- 點任一已知條件可以請 AI 解釋意思
- 歷史紀錄存在瀏覽器 localStorage（本 MVP 無登入／雲端同步）
- 失敗重試：輸入內容不會因為 AI 呼叫失敗而遺失

## AI 串接方式（因為是純靜態網站，無法藏伺服器密鑰）

預設使用 [Pollinations.ai](https://pollinations.ai) 的匿名文字 API（免金鑰，但每個網路環境大約 45 秒只能呼叫一次，適合輕量試用）。

如果想要穩定使用，可以在右上角「設定」填入你自己的免費 API 金鑰，支援任何 OpenAI 相容的服務，例如：

- [OpenRouter](https://openrouter.ai/)（有多個 `:free` 模型，例如 `mistralai/mistral-7b-instruct:free`）
- [Groq](https://console.groq.com/)（速度快，有免費額度）
- [Google Gemini](https://ai.google.dev/)（OpenAI 相容端點）

金鑰只會存在你瀏覽器的 localStorage，不會送到除了你選擇的 AI 服務以外的任何地方，也不會被記錄下來。

## 本機開發

純靜態檔案，直接用任何靜態伺服器打開 `index.html` 即可，例如：

```bash
python3 -m http.server 8000
```

## 部署

本倉庫已設定 GitHub Pages 直接從 `main` 分支 `/`（根目錄）發布，推送到 `main` 即會自動更新。

## 第一階段範圍與限制

- 無帳號系統，紀錄僅存在單一瀏覽器內
- 未做年齡/監護人同意流程，鎖定 12 歲以上使用者為初始假設
- AI 回覆可能不準確，介面會提醒學生對不確定的內容自行確認
- 第一階段聚焦數學與自然科，繁體中文
