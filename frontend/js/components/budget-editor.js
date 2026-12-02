import { escapeHtml } from '../lib/format.js';
export const BUDGET_CATEGORIES = { FOOD:'飲食', CLOTHING_DAILY:'衣著日用', HOUSING:'居住', TRANSPORT:'交通', HEALTHCARE:'醫療健康', INSURANCE_TAX:'保險稅務', LEARNING:'學習成長', LEISURE:'休閒娛樂', FAMILY_SOCIAL:'家庭人情', REPLACEMENT:'耐用品汰換', OTHER:'其他' };
export const BUDGET_FREQUENCIES = { DAILY:'每日', WEEKLY:'每週', MONTHLY:'每月', BIMONTHLY:'每 2 個月', QUARTERLY:'每季', SEMIANNUAL:'每半年', ANNUAL:'每年', EVERY_N_MONTHS:'自訂：每隔幾個月', EVERY_N_YEARS:'自訂：每隔幾年' };

function budgetFrequencyOptions(selected) { return Object.entries(BUDGET_FREQUENCIES).map(([key,label]) => `<option value="${key}" ${key===selected?'selected':''}>${label}</option>`).join(''); }
function budgetCategoryOptions(selected) { return Object.entries(BUDGET_CATEGORIES).map(([key,label]) => `<option value="${key}" ${key===selected?'selected':''}>${label}</option>`).join(''); }

export function renderBudgetEditor({ existing, draft, asOfMonth }) {
  const item=existing || draft || { bucket:'NEED', category:'FOOD', name:'', calculationMode:'RECURRING', occurrenceAmount:'', frequency:'MONTHLY', intervalCount:'1', replacementCycleYears:'4', amountBaseMonth:asOfMonth, adjustForInflation:true, note:'' };
  const isReplacement=item.calculationMode==='REPLACEMENT';
  return `<section class="panel budget-editor" aria-labelledby="budget-editor-title"><div class="panel-title"><div><p class="eyebrow">${existing?'編輯項目':'新增項目'}</p><h2 id="budget-editor-title">${existing ? escapeHtml(existing.name) : '新增一筆生活開銷'}</h2><p>只要回答「花多少、多久一次」，系統就會換算為退休時每月要準備的金額。</p></div><button class="secondary" type="button" id="cancelBudgetEdit">取消</button></div>
    <form id="budgetItemForm" novalidate><div id="budgetErrorSummary" class="budget-error-summary" role="alert" tabindex="-1" hidden><b>請修正以下欄位</b><ul></ul></div>
    <section class="budget-form-section"><div class="budget-section-heading"><span>1</span><div><h3>這筆支出是什麼？</h3><p>先選分類與名稱，方便你之後整理預算。</p></div></div>
    <div class="budget-form-grid budget-basic-grid">
    <label>生活層級<select name="bucket"><option value="NEED" ${item.bucket==='NEED'?'selected':''}>基本需要</option><option value="WANT" ${item.bucket==='WANT'?'selected':''}>品質想要</option></select><small>基本需要是日常必要；品質想要是娛樂、旅遊與興趣。</small></label>
    <label>分類<select id="budgetCategory" name="category">${budgetCategoryOptions(item.category)}</select></label>
    <label class="budget-name-field">項目名稱<input id="budgetName" name="name" maxlength="40" value="${escapeHtml(item.name)}" placeholder="例如：每月餐費、手機、房租" aria-describedby="budgetName-error" required /><small id="budgetName-error" class="field-error"></small></label></div></section>
    <section class="budget-form-section"><div class="budget-section-heading"><span>2</span><div><h3>這筆錢怎麼發生？</h3><p>選一種最接近的情況；另一種的欄位會自動隱藏。</p></div></div><div class="budget-mode-options" role="radiogroup" aria-label="支出類型">
    <label class="budget-mode-card ${!isReplacement?'selected':''}"><input id="budgetModeRecurring" type="radio" name="calculationMode" value="RECURRING" ${!isReplacement?'checked':''}/><span><b>固定／定期支出</b><small>例如餐費、房租、保險、旅遊</small></span></label>
    <label class="budget-mode-card ${isReplacement?'selected':''}"><input id="budgetModeReplacement" type="radio" name="calculationMode" value="REPLACEMENT" ${isReplacement?'checked':''}/><span><b>多年才換一次</b><small>例如手機、電腦、家電、家具</small></span></label></div>
    <div id="budgetRecurringFields" class="budget-mode-fields" ${isReplacement?'hidden':''}><p class="budget-mode-explanation">例如：房租每月 10,000 元，退休後每月就要準備 10,000 元。</p>
    <div class="budget-form-grid budget-calculation-grid">
    <label><span id="budgetAmountLabel">每次花費（TWD）</span><input id="budgetAmount" name="occurrenceAmount" inputmode="numeric" type="number" min="0" step="1" value="${escapeHtml(item.occurrenceAmount)}" placeholder="例如：10000" aria-describedby="budgetAmount-error budgetAmount-hint" required /><small id="budgetAmount-hint">填一次實際會花多少錢。</small><small id="budgetAmount-error" class="field-error"></small></label>
    <label id="budgetFrequencyField">多久花一次？<select id="budgetFrequency" name="frequency">${budgetFrequencyOptions(item.frequency)}</select><small>系統會自動換算成每月平均。</small></label>
    <label id="budgetIntervalField" ${!['EVERY_N_MONTHS','EVERY_N_YEARS'].includes(item.frequency)?'hidden':''}>間隔數量<input id="budgetInterval" name="intervalCount" type="number" min="1" max="120" step="1" value="${escapeHtml(item.intervalCount)}" /><small>例如每 3 個月一次。</small></label>
    <label>金額基準月<input id="budgetAmountBaseMonth" name="amountBaseMonth" type="month" value="${escapeHtml(item.amountBaseMonth || asOfMonth)}" max="${asOfMonth}" required /><small>啟用通膨調整時，從此月份開始計算；修改金額時會更新為本月。</small><small id="budgetAmountBaseMonth-error" class="field-error"></small></label></div></div>
    <div id="budgetReplacementFields" class="budget-mode-fields" ${!isReplacement?'hidden':''}><p class="budget-mode-explanation">例如：筆電 48,000 元、每 4 年換一次；系統會建議每月預留 1,000 元。</p>
    <div class="budget-form-grid budget-calculation-grid">
    <label><span id="budgetReplacementAmountLabel">預計更換金額（TWD）</span><input id="budgetReplacementAmount" inputmode="numeric" type="number" min="0" step="1" value="${escapeHtml(item.occurrenceAmount)}" placeholder="例如：48000" aria-describedby="budgetAmount-error budgetAmount-hint" required /><small>含配件或你預期的總成本。</small></label>
    <label>預計幾年換一次？<input id="budgetReplacementCycle" name="replacementCycleYears" type="number" min="0.1" max="50" step="0.1" value="${escapeHtml(item.replacementCycleYears)}" aria-describedby="budgetReplacementCycle-error" /><small>例如手機 3 年、筆電 4 年。</small><small id="budgetReplacementCycle-error" class="field-error"></small></label>
    <label>金額基準月<input id="budgetReplacementBaseMonth" type="month" value="${escapeHtml(item.amountBaseMonth || asOfMonth)}" max="${asOfMonth}" required /><small>啟用通膨調整時，從此月份開始計算。</small></label></div></div>
    <label class="budget-inflation-toggle"><input id="budgetAdjustForInflation" name="adjustForInflation" type="checkbox" value="true" ${item.adjustForInflation!==false?'checked':''} /><span>隨通膨調整<small>使用共用年通膨率；取消勾選則維持固定金額。</small></span></label></section>
    <section class="budget-form-section budget-optional"><div class="budget-section-heading"><span>3</span><div><h3>需要補充嗎？<em>選填</em></h3><p>想記錄品牌、用途或其他說明時再填。</p></div></div>
    <label class="budget-note">備註<input name="note" maxlength="120" value="${escapeHtml(item.note)}" placeholder="例如：包含保固與配件" /></label></section><div id="replacementSuggestion" class="replacement-suggestion" hidden><b>看起來像耐用品。</b><span>手機、電腦與家電通常不是每年購買，可以改成汰換準備。</span><button type="button" class="text-button" id="useReplacementMode">改用多年汰換</button></div>
    <div class="budget-preview" aria-live="polite"><div><span>換算後會加進退休目標</span><strong id="budgetPreview">每年 0 元 · 每月 0 元</strong></div><small id="budgetPreviewHint">依金額基準月、通膨設定及週期換算為本月幣值。</small></div>
    <div class="budget-editor-actions"><button class="primary" type="submit">${existing?'儲存修改':'新增項目'}</button></div></form></section>`;
}
