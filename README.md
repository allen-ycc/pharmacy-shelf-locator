# 藥品儲位速查

社區藥局用的藥品儲位查詢網站。店內所有人用手機或電腦開同一個網址，就能查藥品放在哪個儲位、回報架上庫存不足，資料在所有裝置間同步。

A shared drug-shelf lookup for community pharmacies (Traditional Chinese UI): search a drug to see where it is stored, browse each shelf, flag low stock, and keep every device in sync. Runs on Netlify (static page + one serverless function + Netlify Blobs).

## 功能

- **搜尋**：輸入商品名、學名或規格，邊打字邊出現建議清單，立即顯示藥品所在儲位
- **儲位索引**：依區域分組（A1、A2…、木櫃、檯面…）的摺疊列表，每個儲位都能展開直接看裡面的藥品
- **一藥多儲位**：同一藥品可放在多個儲位
- **儲位整批改名**：改一次，套用到放在該儲位的所有藥品；改成已有的儲位會合併
- **查同成分**：依學名列出成分相同的藥品，以及含相同成分的複方（彈跳視窗）
- **架上庫存不足**：一鍵回報，提醒顯示在首頁，補貨後手動取消
- **匯出／匯入**：一鍵匯出 CSV（Excel 可直接開），匯入 CSV／JSON；附匯入格式說明頁與範本下載
- **即時同步**：資料存在雲端，所有裝置共用，頁面每 20 秒自動更新
- **共用密碼**：查詢不需密碼；新增、修改、刪除、回報缺貨、匯入需要藥局共用密碼（每台裝置輸入一次）
- **更新公告**：介面更新時，每台裝置進站會看到一次簡短公告

## 架構

```
public/index.html            前端頁面（單一檔案，無建置步驟、無框架）
public/import-guide.html     匯入試算表格式說明頁
netlify/functions/drugs.mjs  API：GET /api/drugs 讀取、POST /api/drugs 寫入
netlify.toml                 Netlify 設定
```

- 所有藥品存在 Netlify Blobs 的一個 JSON 物件裡（store `pharmacy-shelf`、key `all`），頁面一次讀取全部資料，在瀏覽器端搜尋。
- 寫入以「操作」送出（新增、編輯、刪除、回報缺貨、儲位改名、匯入），由伺服器套用並用 ETag 條件寫入、衝突時重試，多人同時修改不會互相覆蓋。
- 讀取支援 `If-None-Match`，資料沒變時回傳 304。

每筆藥品的資料：

```json
{ "brand": "脈優 Norvasc", "spec": "5mg", "name": "Amlodipine",
  "locations": ["A1-2", "冷藏櫃"], "note": "30 顆盒裝",
  "low": false, "lowAt": null, "createdAt": "…", "updatedAt": "…" }
```

## 部署到 Netlify

需要 Node.js 18 以上與一個 Netlify 帳號（免費方案即可）。

```bash
npm install
npx netlify-cli login
npx netlify-cli init          # 建立新的 Netlify 專案
npx netlify-cli env:set SHELF_PASSWORD 你的共用密碼
npx netlify-cli deploy --prod
```

也可以在 Netlify 後台連結 GitHub repo 自動部署：Publish directory 填 `public`，並在 Project configuration → Environment variables 新增 `SHELF_PASSWORD`。

- 修改 `SHELF_PASSWORD` 後要重新部署才會生效。已記住舊密碼的裝置，下次編輯時會被要求重新輸入。
- 密碼只存在 Netlify 的環境變數，不在程式碼裡；請勿把密碼寫進 repo。

> **注意 Netlify 免費方案的額度**：免費方案以點數計費，每次正式部署會扣點，部署太頻繁可能一個月內就用完，之後部署會被跳過。網站平常運作（查詢、讀寫資料）用量很小。建議修改累積幾項後再一次部署，並在 Netlify 後台的 Usage 頁面留意用量。

## 自訂

打開 `public/index.html`，最上方的 `SITE_CONFIG`：

```js
const SITE_CONFIG = {
  shopName: '○○藥局',                 // 頁首與分頁標題的店名
  shelfPattern: /^([A-Z]+\d+)-/,       // A1-3 → 歸入「A1」組
  groups: [                            // 其他儲位依序比對，符合第一條就放進該組
    { name: '木櫃', match: loc => loc.startsWith('木櫃') },
    { name: '冷藏', match: loc => loc.includes('冷藏') },
    { name: '檯面', match: loc => loc.includes('檯') },
  ],
  otherGroup: '其他',                  // 都不符合的儲位
};
```

發布更新公告：修改同一段下方的 `ANNOUNCEMENT`，填入新的 `id`、日期和 2–5 句更新內容。

配色定義在 `index.html` `<style>` 開頭的 `:root` 變數。

## 匯入格式

試算表第一列為標題，欄位：`商品名, 規格, 學名, 儲位, 備註, 架上庫存不足`（商品名與學名至少填一個，儲位必填；一格內多個儲位以「、」分隔）。完整說明見網站上的「匯入格式說明」頁（`public/import-guide.html`）。

## 授權

MIT License，見 [LICENSE](LICENSE)。
