const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root,p),'utf8');

const modules = new Map();
function load(file) {
  if (modules.has(file)) return modules.get(file);
  const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { jsx:ts.JsxEmit.ReactJSX, module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022 }
  }).outputText;
  const out = {};
  modules.set(file,out);
  new Function('require','exports',js)(id => id.startsWith('.') ? load(path.resolve(path.dirname(file), id + '.ts')) : require(id),out);
  return out;
}

const { resolveCardPaymentBadge: badge, resolvePaymentInfo: payment } = load(path.join(root,'src/utils/priceHelper.ts'));
const Card = load(path.join(root,'src/components/cards/CardRecordedPrice.tsx')).default;
const saved = (raw, fields = {}, props = {}) => renderToStaticMarkup(React.createElement(Card,{raw,paymentInfo:payment({cost:raw,...fields}),...props}));
const onlyText = html => html.replace(/<[^>]*>/g,'');
const partial = payment({cost:'100 EUR',depositPaid:'60 EUR',paymentStatus:'da_saldare'});
assert.equal(badge(partial).text,'€100'); // Front keeps full price, not €40 outstanding.
assert.equal(partial.remainingNum,40); // Budget behavior untouched.
assert.equal(badge(partial).className,'hounigo-ds-pay-dasaldare');
assert.equal(badge(partial).accessibleLabel,partial.compactPaymentText);
assert.equal(badge(payment({cost:'100 EUR',paymentStatus:'saldato'})).className,'hounigo-ds-pay-saldato');
assert.equal(onlyText(saved('852.82',{paymentStatus:'saldato'})),'€852,82');
assert.equal(onlyText(saved('852.82',{currencyUncertain:true,paymentStatus:'saldato'})),'852,82');
assert.equal(onlyText(saved('852.82 NZD',{}, {onTogglePayment:()=>{}})),'852,82 NZD');
assert.equal(onlyText(saved('21,20 AUD', {currencyUncertain:true})), '21,20 AUD');
assert.doesNotMatch(saved('852.82 NZD',{}, {onTogglePayment:()=>{}}),/<button/);
assert.match(saved('852.82 EUR',{paymentStatus:'saldato'}, {onTogglePayment:()=>{}}),/<button/);
assert.equal(onlyText(saved('$100')),'$100');
assert.equal(onlyText(saved('100',{conversionType:'stimata'})),'~€100');
assert.equal(onlyText(saved('0 EUR')),'€0');
assert.equal(onlyText(saved('0 NZD')),'0 NZD');
assert.equal(onlyText(saved('Gratuito')),'Gratuito');
assert.equal(onlyText(saved('Incluso')),'Incluso');
assert.equal(saved('$$'),'');
assert.equal(saved(''),'');
assert.equal(saved(undefined,{originalCost:852.82,originalCurrency:'NZD'}),'');
assert.equal(onlyText(saved('35,50 EUR',{}, {label:'Conto pagato'})),'€35,50');
assert.doesNotMatch(saved('35,50 EUR',{}, {label:'Conto pagato'}),/<button/);
for (const name of ['Alloggio','Attivita','Shopping','Trasporto','Ristorante']) {
  const code = read('src/components/cards/'+name+'Card.tsx');
  assert.match(code, /canSeePrivateInfo && <CardRecordedPrice raw=/);
  assert.doesNotMatch(code, /\{(?:paymentInfo\.)?compactPaymentText\}/);
}
assert.doesNotMatch(read('src/components/cards/RistoranteCard.tsx'), /handleTogglePayment/);
console.log('PASS price labels: total, foreign or unknown currency, recorded zero, partial, missing and guest guards.');
