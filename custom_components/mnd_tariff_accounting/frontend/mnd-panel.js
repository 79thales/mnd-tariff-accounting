/* MND: přibalený panel a Lovelace karta bez externích frontend závislostí.
 * Částky se posílají jako řetězce. Oprávnění i validace jsou na serveru.
 * Každý formulář ukládá jednu revizi; neúspěch nezobrazuje jako úspěch.
 * Generátor načítá společnou backend šablonu, sám nevytváří novou kompozici.
 */
const DOMAIN = "mnd_tariff_accounting";
/* BRAND_ICON_START — generuje scripts/render_brand.cjs z brand/icon.svg. */
const BRAND_ICON = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 180 180\" fill=\"none\"> <g stroke=\"var(--mnd-mark,#2b6e33)\" stroke-width=\"13\" stroke-linejoin=\"round\" stroke-linecap=\"round\"> <path d=\"M121 54V34H137V69\"/> <path d=\"M32 81L90 29L148 81H139V145H41V81Z\"/> </g> <g fill=\"var(--mnd-mark,#2b6e33)\"> <rect x=\"103\" y=\"127\" width=\"12\" height=\"19\" rx=\"4\"/> <rect x=\"116\" y=\"115\" width=\"12\" height=\"31\" rx=\"4\"/> <rect x=\"129\" y=\"102\" width=\"12\" height=\"44\" rx=\"4\"/> </g> <path fill=\"var(--mnd-lime,#a8be32)\" d=\"M80 60C87 77 64 84 64 101C64 115 74 124 86 124C101 124 111 112 107 99C105 90 99 84 100 76C96 83 93 88 91 91C92 78 86 67 80 60Z\"/> <path fill=\"var(--mnd-mark,#2b6e33)\" d=\"M83 99C84 107 75 109 79 116C81 121 87 122 91 117C95 111 87 107 87 104L84 109Z\"/> </svg>";
/* BRAND_ICON_END */
const Base = globalThis.HTMLElement || class {};
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const canonical = value => JSON.stringify(value && typeof value === "object" ?
  (Array.isArray(value) ? value.map(v => JSON.parse(canonical(v))) : Object.fromEntries(Object.keys(value).sort().map(k => [k, JSON.parse(canonical(value[k]))]))) : value);

/* Nativní stack vytváří hui-card, který obnoví kartu po pozdní registraci.
 * Rozbalujeme pouze jediného potomka: uživatelské složené karty nelze
 * bezpečně převzít jako generovanou kartu jednoho účtu a místa. */
export const accountingCard = card => card?.type === "vertical-stack" && card.cards?.length === 1
  ? accountingCard(card.cards[0]) : card;

export function mergeViews(current, views, {update=false}={}) {
  /* Jediné uložení přidává celou sadu. Cizí views a nastavení zůstanou stejné.
   * Kolize nejsou pokyn ke smazání, nahrazení ani slepému opakování zápisu. */
  if (!Array.isArray(current?.views) || current.strategy) throw new Error("overview_not_editable");
  if (new Set(views.map(v => v.path)).size !== views.length) throw new Error("duplicate_view_path");
  const collision = views.find(v => current.views.some(old => old.path === v.path));
  if (collision && !update) throw new Error("view_exists:" + collision.path);
  if(update){
    /* Nahrazujeme pouze vlastní kartu téhož účtu a místa. Cizí karty,
     * pořadí, view_layout a uživatelské vlastnosti pohledu zůstávají.
     * Nejednoznačná kolize se zastaví před jediným uložením. */
    const replacements=new Map(views.map(v=>[v.path,v]));
    const merged=current.views.map(old=>{
      const next=replacements.get(old.path);if(!next)return old;
      const card=accountingCard(next.cards?.[0]);
      const own=old.cards?.filter(c=>{const inner=accountingCard(c);return inner?.type==="custom:mnd-accounting-card"&&inner.entry_id===card?.entry_id&&inner.place===card?.place;})||[];
      if(own.length!==1)throw new Error("foreign_view_conflict:"+old.path);
      replacements.delete(old.path);
      return {...old,subview:next.subview??false,...(next.back_path?{back_path:next.back_path}:{}),
        cards:old.cards.map(c=>{
          if(c!==own[0])return c;
          const inner=accountingCard(c);
          const merged={...inner,...card,entities:{...inner.entities,...card.entities}};
          // Starší přímou kartu migrujeme; existující obal zachová lokální volby.
          return next.cards[0].type==="vertical-stack"
            ? {...(c.type==="vertical-stack"?c:{}),...next.cards[0],cards:[merged]} : merged;
        })};
    });
    return {...current,views:[...merged,...replacements.values()]};
  }
  return {...current, views: [...current.views, ...views]};
}

export async function addViews(callWS, expected, views, options={}) {
  /* Náhled obsahuje aktuální Overview. Před zápisem kontrolujeme celou
   * konfiguraci znovu. Výpadek odpovědi vyřeší čtení, nikoli druhé přidání.
   * HA nativní save nemá CAS parametr: cizí změnu během samotného save
   * nelze zcela vyloučit; tato mez je popsána v dokumentaci. */
  const panels = await callWS({type:"get_panels"});
  if (panels.lovelace?.config?.mode !== "storage") throw new Error("overview_not_storage");
  const latest = await callWS({type:"lovelace/config"});
  if (canonical(latest) !== canonical(expected)) throw new Error("overview_changed");
  const merged = mergeViews(latest, views, options);
  try {
    await callWS({type:"lovelace/config/save", config:merged});
  } catch {
    const saved = await callWS({type:"lovelace/config"});
    if (canonical(saved) !== canonical(merged)) throw new Error("save_unconfirmed");
  }
  const verified = await callWS({type:"lovelace/config"});
  if (canonical(verified) !== canonical(merged)) throw new Error("save_changed_after_write");
  return {path: views[0].path};
}

/* Vlastní CSS je odvozené od veřejného Moje MND, nikoli jeho kopie.
 * Paleta, typografie a rozestupy viz docs/VZHLED_MND.md. Písmo Avenir se
 * využije jen pokud je místně dostupné; fonty a CSS MND se nestahují za běhu.
 * Tmavý režim určuje HA hass.themes.darkMode, nikoli nastavení OS. */
export const CSS = `
:host{--mnd-mark:#2b6e33;--mnd-green:#2b6e33;--mnd-lime:#a8be32;--mnd-surface:#fff;--mnd-bg:#f6f8f6;--mnd-text:#2e332e;--mnd-muted:#545c58;--mnd-border:#c0d1c0;--mnd-soft:#eef4e9;--mnd-danger:#b82025;--mnd-actual:#2b6e33;--mnd-estimate:#a8be32;--mnd-focus:#2b6e33;display:block;color:var(--mnd-text);font:15px/1.5 Avenir,"Avenir Next",Arial,sans-serif;background:var(--mnd-bg);color-scheme:light}
:host([dark]){--mnd-mark:#d7e9d2;--mnd-surface:#202a24;--mnd-bg:#17201b;--mnd-text:#f0f4f0;--mnd-muted:#c1ccc4;--mnd-border:#506957;--mnd-soft:#2b3e2b;--mnd-danger:#ffaaa8;--mnd-actual:#76bb7c;--mnd-estimate:#c1d85f;--mnd-focus:#a8be32;color-scheme:dark}
*{box-sizing:border-box}main{max-width:1320px;margin:auto;padding:28px}header{display:flex;justify-content:space-between;align-items:center;gap:24px;flex-wrap:wrap;padding:4px 0 22px}.brand{display:flex;align-items:center;gap:14px}.brand strong{display:block;font-size:24px;color:var(--mnd-green);letter-spacing:-.7px}:host([dark]) .brand strong{color:var(--mnd-estimate)}.brand small{color:var(--mnd-muted);font-size:13px}.mark{height:48px;width:48px;display:grid;place-items:center;color:var(--mnd-green);background:var(--mnd-soft);border-radius:8px}.mark ha-icon{--mdc-icon-size:30px}.account-picker{display:flex;gap:12px;align-items:end;flex-wrap:wrap}.account-picker label{margin:0;min-width:160px}
.hero{padding:26px 30px;margin:0 0 18px;border-radius:8px;background:linear-gradient(110deg,#2b6e33 30%,#1b5c22 75%,#a8be32 160%);color:#fff;position:relative;overflow:hidden}.hero:after{content:"";position:absolute;right:-60px;top:-100px;width:260px;height:260px;border:36px solid #a8be3233;border-radius:50%;pointer-events:none}.hero .eyebrow{font-size:12px;letter-spacing:1px;text-transform:uppercase;color:#e2ebcb;margin:0 0 6px}.hero h1{font-size:30px;line-height:1.3;margin:0 0 8px}.hero p{position:relative;z-index:1;max-width:850px;margin:0;color:#fff}.hero .hero-meta{margin-top:12px;font-size:13px;color:#e2ebcb}
h2{font-size:21px;line-height:1.35;margin:0 0 18px}h3{font-size:18px;margin:0 0 14px}p{margin:8px 0}.muted{color:var(--mnd-muted)}nav{display:flex;gap:8px;border-bottom:1px solid var(--mnd-border);margin:0 0 24px;overflow-x:auto;overscroll-behavior:contain}button,input,select,textarea{font:inherit}button{cursor:pointer;border:1px solid var(--mnd-border);background:var(--mnd-surface);color:var(--mnd-text);border-radius:8px;padding:10px 20px;font-weight:600;min-height:44px;transition:background .15s,border-color .15s}button:hover{border-color:var(--mnd-green);background:var(--mnd-soft)}button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:3px solid var(--mnd-focus);outline-offset:3px}nav button,nav a{border:0;border-bottom:3px solid transparent;border-radius:0;background:transparent;padding:14px 16px;white-space:nowrap;color:var(--mnd-muted);font-weight:600;text-decoration:none;min-height:48px}nav .active{color:var(--mnd-text);border-bottom-color:var(--mnd-lime)}button.primary{background:var(--mnd-green);color:#fff;border-color:var(--mnd-green)}button.primary:hover{background:#1b5c22}button:disabled{opacity:.5;cursor:wait}a{color:var(--mnd-green)}:host([dark]) a{color:var(--mnd-estimate)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:18px;margin-bottom:24px}.card,section,form{border:1px solid var(--mnd-border);border-radius:8px;background:var(--mnd-surface);padding:24px;min-width:0;box-shadow:0 8px 26px #2e332e06}.card{position:relative;overflow:hidden;border-top:3px solid var(--mnd-green)}.card:nth-child(3n){border-top-color:var(--mnd-lime)}section{margin-bottom:22px}.value{font-size:30px;font-weight:600;letter-spacing:-.8px;margin-top:12px;color:var(--mnd-text)}.value small{font-size:16px;font-weight:400;letter-spacing:0}.label{font-size:14px;color:var(--mnd-muted)}.metric{cursor:pointer}.metric:hover{border-color:var(--mnd-green)}.notice{padding:16px 20px;background:var(--mnd-soft);border-left:4px solid var(--mnd-lime);border-radius:0 8px 8px 0;margin:18px 0}.error{border-left-color:var(--mnd-danger);color:var(--mnd-danger)}.forms{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr));gap:22px;align-items:start}label{display:block;margin:12px 0 6px;color:var(--mnd-muted);font-size:14px}input,select,textarea{width:100%;padding:11px 12px;border:1px solid var(--mnd-border);border-radius:4px;background:var(--mnd-surface);color:var(--mnd-text);min-height:46px;margin-top:4px}input[type=checkbox]{width:18px;height:18px;min-height:0;vertical-align:middle;margin:0 6px 2px 0;accent-color:var(--mnd-green)}textarea{font:12px/1.5 monospace;min-height:240px}form button{margin-top:18px}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;font-size:14px}th,td{text-align:left;padding:14px 12px;border-bottom:1px solid var(--mnd-border);white-space:nowrap}th{color:var(--mnd-muted);background:var(--mnd-bg);font-weight:600}td input{min-width:130px}tbody tr:hover{background:var(--mnd-soft)}.row{display:flex;gap:12px;align-items:center;flex-wrap:wrap}.row>*{flex:1;min-width:140px}.row button{flex:0 0 auto}.tag{display:inline-block;font-size:12px;font-weight:600;padding:5px 10px;border-radius:4px;background:var(--mnd-soft)}svg{width:100%;height:auto}.legend{display:flex;gap:20px;flex-wrap:wrap;font-size:13px}.dot{display:inline-block;width:12px;height:12px;margin-right:7px;background:var(--mnd-actual)}.dot.estimated{background:var(--mnd-estimate)}.dot.future{border:1px dashed var(--mnd-actual);background:transparent}.no-data{padding:40px 15px;text-align:center;color:var(--mnd-muted)}footer{font-size:12px;padding:8px 0 20px}.connection{font-size:13px;display:flex;gap:12px;flex-wrap:wrap}
@media(max-width:650px){main{padding:14px}header{gap:16px;padding-bottom:16px}.brand strong{font-size:21px}.account-picker{width:100%}.account-picker label{flex:1;min-width:140px}.hero{padding:22px 20px}.hero h1{font-size:25px}.value{font-size:27px}nav{margin-bottom:18px}nav button,nav a{padding:12px}section,.card,form{padding:18px}.grid{gap:12px;grid-template-columns:repeat(auto-fit,minmax(155px,1fr))}.hero:after{opacity:.5}th,td{padding:12px 10px}}
.billing-summary table{table-layout:fixed}.billing-summary td:first-child,.billing-summary th:first-child{width:64%;white-space:normal}.billing-summary td:last-child{font-weight:600;text-align:right;white-space:nowrap}.billing-summary .period{font-weight:600}.balance-value{font-size:34px;font-weight:700;letter-spacing:-.6px;margin:6px 0 22px}.billing-plot{width:100%;display:block;overflow:visible}.billing-plot text{font:19px Avenir,Arial,sans-serif;fill:var(--mnd-muted)}.billing-plot circle:focus,.billing-plot g:focus{outline:3px solid var(--mnd-focus);outline-offset:3px}.chart-legend{display:flex;justify-content:center;gap:12px 18px;flex-wrap:wrap;font-size:13px;margin:14px 0}.chart-legend span{display:inline-flex;align-items:center;gap:7px}.chart-legend i{display:inline-block;width:12px;height:12px;border-radius:50%}.axis-unit{font-size:13px;margin:0;color:var(--mnd-muted)}.metric.value{background:transparent;border:0;padding:0;text-align:left;min-height:44px;box-shadow:none;max-width:100%}.metric.value small{white-space:nowrap}.billing-summary .muted,.billing-chart .muted{font-size:13px;line-height:1.55}.billing-summary h3{margin:16px 0 4px}
@media(max-width:650px){.billing-plot text{font-size:22px}.billing-summary td,.billing-summary th{padding:12px 6px}.billing-summary td:last-child{font-size:15px}.balance-value{font-size:31px}.metric.value{font-size:25px}.grid .label{font-size:13px}}
/* Kompaktní kompozice patří pouze hlavnímu přehledu. Detailní účetní
 * tabulky a administrační formuláře si ponechávají své dosavadní rozměry. */
.overview-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:16px;margin-bottom:16px}.overview-grid>section{padding:16px;margin:0}.overview-grid h2{font-size:19px;margin-bottom:12px}.overview-grid h3{font-size:17px;margin-bottom:6px}.overview-grid p{margin:6px 0}.overview-grid .muted{font-size:13px;line-height:1.45}.overview-grid .grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-bottom:12px}.overview-grid .card{padding:12px}.overview-grid .card .value{font-size:22px;margin-top:8px}.overview-grid .balance-value{font-size:29px;margin:4px 0 10px}.overview-grid details{margin-top:10px}.overview-grid summary{cursor:pointer}.overview-grid+.weekly-consumption{padding:16px;margin-bottom:16px}.weekly-consumption .billing-plot{max-height:280px}
@media(min-width:1050px){.overview-grid{grid-template-columns:repeat(3,minmax(0,1fr));align-items:stretch}}
@media(max-width:650px){.overview-grid>section,.overview-grid .card{padding:16px}.overview-grid .card .value{font-size:20px}.overview-grid .grid{gap:10px}.overview-grid+.weekly-consumption{padding:16px}}
.editor-intro{margin:0 0 20px;line-height:1.5}.editor-groups{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:20px;align-items:start}.editor-group{min-width:0}.editor-group>h2{font-size:19px;margin:0 0 12px}.editor-item{border:1px solid var(--mnd-border);border-radius:8px;background:var(--mnd-surface);margin-bottom:10px;overflow:hidden}.editor-item>summary{cursor:pointer;min-height:64px;padding:14px 16px;line-height:1.4}.editor-item>summary:focus-visible{outline:2px solid var(--mnd-lime);outline-offset:-3px}.editor-item>summary>span{display:inline;min-width:0}.editor-item strong{font-size:16px}.editor-description{display:block;font-size:13px;color:var(--mnd-muted);margin:5px 0 0 18px}.editor-item[open]>summary{border-bottom:1px solid var(--mnd-border);background:var(--mnd-soft)}.editor-item>form,.editor-item>section{border:0;border-radius:0;padding:16px;margin:0;box-shadow:none}.editor-item>form>h3,.editor-item>section>h2{display:none}.editor-item label{overflow-wrap:anywhere}.editor-item select{max-width:100%}
.configuration-help{margin:0 0 20px;padding:12px 16px;border:1px solid var(--mnd-border);border-radius:8px;line-height:1.5}.configuration-help>summary{cursor:pointer;font-weight:600;min-height:24px}.configuration-help p{margin:10px 0}.configuration-help a{display:inline-block;padding:5px 0}.configuration-help>summary:focus-visible{outline:2px solid var(--mnd-lime)}
@media(max-width:650px){.editor-groups{grid-template-columns:minmax(0,1fr);gap:18px}.editor-item>summary{padding:13px 14px}.editor-item>form,.editor-item>section{padding:14px}}
@media(prefers-reduced-motion:reduce){*{transition:none!important}}`;

const TABS = {overview:"Přehled",readings:"Spotřeba",accounting:"Účetnictví",forecasts:"Prognózy",editor:"Editor",history:"Historie a doklady",dashboard:"Generate dashboard"};
const EN = {"Přehled":"Overview","Spotřeba":"Consumption","Účetnictví":"Accounting","Prognózy":"Forecasts","Editor":"Editor","Historie a doklady":"History and documents","Historie odečtů":"Reading history","Stav podkladů":"Data quality","Aktuální odvozený stav":"Current derived meter reading","Poslední odečet MND":"Last MND reading","Známé náklady":"Known costs","Skutečně zaplaceno":"Actual payments","Průběžné saldo":"Running balance","Spotřeba vyhodnoceného období":"Evaluated period consumption","Platby a předpisy":"Payments and prescriptions","Vyúčtování":"Invoices","Cenové úseky":"Tariff periods","Historie prognóz":"Forecast history","Uložený výhled MND":"Saved MND forecast","Období a zdroj měření":"Period and measurement source","Ruční fyzický odečet":"Manual physical reading","Platba / předpis / vratka":"Payment / prescription / refund","Smluvní cenový úsek":"Contract tariff period","Převod objemu na energii":"Volume to energy conversion","Potvrzení vyúčtování":"Confirm invoice","Souběžná kalibrace senzoru":"Synchronous sensor calibration","Uložit do evidence HA":"Save to HA records","Název místa":"Supply point name","Začátek období":"Period start","Konec období (výlučně)":"Period end (exclusive)","Počáteční kredit / dluh (Kč)":"Opening credit / debit (CZK)","Úplnost skutečných úhrad potvrzena":"Actual payment completeness confirmed","Povolit odhad rozdělení podle dnů":"Allow estimated allocation by days","Místní zdroj":"Local source","Kumulativní senzor m³":"Cumulative m³ sensor","Identita segmentu / plynoměru":"Segment / meter identity","Číslo plynoměru":"Meter number","Kumulativní stav (m³)":"Cumulative reading (m³)","Skutečný čas ISO 8601 včetně pásma":"Actual ISO 8601 time including offset","Poznámka":"Note","Druh":"Role","Částka Kč":"Amount CZK","Datum události":"Event date","Od (včetně)":"From (inclusive)","Do (bez tohoto dne)":"To (exclusive)","Název":"Name","Obchodní Kč/MWh":"Commodity CZK/MWh","Ostatní variabilní Kč/MWh":"Other variable CZK/MWh","Stálé Kč/měsíc":"Fixed CZK/month","Ceny zahrnují DPH":"Prices include VAT","DPH % u cen bez DPH":"VAT % for net prices","Všechny složky doloženy":"All components documented","Potvrzen poměr neúplného měsíce podle dnů":"Calendar-day proration confirmed","Role":"Role","Zdroj ceny":"Price evidence","Orientační koeficient (odhad)":"Indicative coefficient (estimate)","Faktura / zdroj koeficientu":"Invoice / conversion evidence","Číslo dokladu":"Invoice number","Celkové náklady Kč":"Total cost CZK","Výsledek Kč: + přeplatek / − nedoplatek":"Result CZK: + surplus / − deficit","Potvrzuji opsané údaje z dokladu":"I confirm the transcribed invoice values","Registrovaný účet":"Configured account","Vyberte účet":"Select account","Měsíční zálohy":"Monthly advances","Měsíc":"Month","Předpis Kč":"Prescribed CZK","Uhrazeno Kč":"Paid CZK","Datum skutečné úhrady":"Actual payment date","Uložit celé období":"Save the entire period","Obnovit MND":"Refresh MND","Pokračovat v historii MND":"Continue MND history","Pozastavit úlohu":"Pause task","Historie senzoru HA":"HA sensor history","Načíst historii senzoru":"Read sensor history","Záloha ZIP včetně dokladů":"ZIP backup including documents","Stáhnout účetní archiv JSON":"Download accounting JSON","Export odečtů CSV":"Export readings as CSV","Ověřit odchylku":"Evaluate forecast difference","Porovnat uložený výhled s fakturou":"Compare saved forecast with invoice","Potvrzuji shodné hranice a energetickou bázi":"I confirm matching boundaries and energy basis","Vlastní sezonní odhad":"Local seasonal forecast","Vypočítat sezonní odhad":"Calculate seasonal forecast","needs_configuration":"Configuration required","incomplete":"Incomplete","complete":"Complete","not_connected":"Not connected","anchor_time_unpaired":"The anchor has no synchronous sensor sample","calibration_required":"Calibration required","sensor_reset":"Sensor reset detected","sensor_gap":"Measurement continuity interrupted","state_at_date":"Manual reading at its recorded date","derived_state":"Derived from the anchor and valid sensor increments"};
/* Zdrojové popisy dokladů a uživatelské texty se nepřekládají. Překlad
 * mění pouze popisky aplikace, nikdy hodnoty options posílané serveru. */
Object.assign(EN,{
  "Zálohy zahrnuté do výhledu":"Advances included in the forecast",
  "Výhled zahrnuje předpokládanou zálohu, která dosud není v podkladech MND.":"The forecast includes an assumed advance not yet present in MND records.",
  "Historie HA se rozchází s odečty MND. Pro dotčené intervaly se používá orientační rozdělení odečtů MND.":"HA history differs from MND readings. The affected intervals use an estimated allocation of MND readings.",
  "Historie HA se rozchází s fyzickými odečty MND; zkontrolujte podklady měření.":"HA history differs from physical MND readings; check the measurement evidence.",
  "Potvrzuji, že historický i aktuální senzor měří stejný plynoměr":"I confirm that the historical and current sensors measure the same gas meter",
  "Náš odhad podle spotřeby":"Our consumption-based estimate",
  "Spotřeba podle měření dosud":"Measured consumption so far",
  "Vlastní odhad zatím není dostupný.":"The own estimate is not available yet.",
  "Chybí přesně časovaný odečet plynoměru na začátku účetního období.":"A precisely timed meter reading at the beginning of the billing period is missing.",
  "Chybí souvislá roční historie skutečného měření pro sezónní odhad.":"A continuous year of actual measurements is needed for the seasonal forecast.",
  "Propojení historického a aktuálního zdroje měření není doloženo.":"The connection between historical and current measurement sources is not verified.",
  "Chybí jednoznačný převod m³ na energii pro celé období.":"An unambiguous volume-to-energy conversion for the entire period is missing.",
  "Chybí platná návaznost měření na plynoměr nebo aktuální údaj.":"A valid meter connection or current measurement is missing.",
  "Ověřte dostupnost období, cen a plateb.":"Check the period, price and payment evidence.",
  "Zkontrolovat podklady":"Check inputs",
  "Poslední měření":"Last measurement",
  "Odhad zahrnuje sezónní profil a orientační zbývající část dne.":"The estimate uses a seasonal profile and an approximate remaining part of today.",
  "Odhad odběru celkem podle měření":"Total consumption forecast from measurements",
  "Odhad nákladů podle měření":"Cost forecast from measurements",
  "Očekávané budoucí zálohy":"Expected future advances",
  "Očekávané platby celkem":"Expected total payments",
  "Doložené odečty se rozcházejí nebo byl změněn plynoměr.":"The documented readings conflict or the meter has changed.",
  "Úhrady nebo budoucí předpisy záloh nejsou dostatečně doložené.":"Payments or future advance prescriptions are not sufficiently documented.",
  "Použitý převod m³ na energii je orientační.":"The volume-to-energy conversion is an estimate.",
  "Budoucí regulované ceny používají poslední známé sazby.":"Future regulated prices use the last known rates.",
  "Orientační náklady dosud":"Estimated cost so far",
  "Stálá platba za dnešek není zahrnuta do dosavadních nákladů; celkový výhled ji obsahuje.":"Today's fixed charge is excluded from the cost so far but included in the total forecast.",
  "Náklady – odhad MND":"Costs – MND-based estimate",
  "Vlastní odhad nákladů":"Own cost estimate",
  "Aktualizace podkladů MND":"MND data updated",
  "Pokrytí roční historie":"Coverage of one-year history",
  "Chybějící měsíce nebo jejich části":"Missing months or parts of months",
  "dní":"days",
  "Orientační odhad z odečtů MND a měření HA":"Approximate estimate from MND readings and HA measurements",
  "Spotřeba dosud (orientačně)":"Consumption so far (approximate)",
  "Denní odečty MND jsou časově přibližné. Starší spotřeba mezi odečty je rozdělena rovnoměrně; chybějící hodiny nejsou nulová spotřeba.":"MND daily readings have approximate timing. Older consumption is distributed evenly between readings; missing hours are not zero consumption.",
  "Vazba zdrojů HA je předpokládaná; ověřte ji v nastavení.":"The link between HA sources is assumed; verify it in settings.",
  "Nejnovější vzorky nelze bezpečně navázat. Odhad používá poslední uzavřenou hodinu.":"Recent samples cannot be linked safely. The estimate uses the last completed hour.",
  "Dnů historického profilu doplněných odhadem z MND":"Historical profile days estimated from MND readings",
  "Potvrdit vazbu zdrojů":"Confirm source link",
  "Chybí návazné vzorky zdroje od začátku období.":"Continuous source samples from the start of the period are missing.",
  "Historický zdroj změnil jednotku nebo ji neuvádí; návaznost je třeba ověřit.":"The historical source changed or does not report its unit; continuity must be verified.",
  "Výhled podle prognózy MND":"Estimate based on MND forecast",
  "Nedostupné měření průtoku":"Unavailable flow measurement",
  "Vlastní evidence (volitelné)":"Own records (optional)",
  "Pro přehled MND nemusíte nic vyplňovat. Období a zaplacené zálohy se zobrazují z načtených údajů MND.":"You do not need to fill anything in for the MND overview. The period and paid advances use imported MND data.",
  "Vlastní evidence slouží jen pro ručně zadané platby, ceny, faktury a vlastní výpočet salda. Pokud ji chcete používat, nastavte její období. Zálohy MND znovu neopisujte.":"Own records are for manually entered payments, prices, invoices and your own balance calculation. Configure their period only if you want to use them. Do not enter MND advances again.",
  "Nastavit období vlastní evidence":"Configure own records period",
  "Měření a vlastní evidence":"Measurement and own records",
  "Plynoměr, senzory objemu a průtoku; období pouze pro volitelnou vlastní evidenci.":"Gas meter, volume and flow sensors; the period is only for optional own records.",
  "Zdroj průtoku nemá platný aktuální údaj. Chybějící údaj není nulový odběr.":"The flow source has no valid current value. Missing data is not zero consumption.",
  "Nastavit období":"Configure period","Zobrazit zálohy MND":"Show MND advances","Zkontrolovat zdroj průtoku":"Check flow source",
  "Odběrné místo":"Supply point","Plyn · moje domácnost":"Gas · my home","Vaše energie pod kontrolou":"Your energy at a glance",
  "Spotřeba, zálohy a vyúčtování na jednom místě":"Consumption, advances and invoices in one place",
  "Odečet MND je kotvou pro navazující měření":"MND readings anchor subsequent measurements",
  "Komunitní integrace pro Home Assistant · revize archivu":"Community integration for Home Assistant · archive revision",
  "Kč":"CZK","neznámé":"unknown","nepřipojeno":"not connected","Datum odečtu MND:":"MND reading date:","Navazující měření:":"Subsequent measurement:",
  "Průběžné saldo je místní výpočet. Potvrzené vyúčtování a zbývající vypořádání najdete v Účetnictví.":"The running balance is calculated locally. Confirmed invoices and outstanding settlements are shown in Accounting.",
  "Spotřeba a prognózy MND":"MND consumption and forecasts","Dosud nebyl importován snapshot prognózy.":"No forecast snapshot has been imported yet.",
  "Přesný čas":"Exact time","Plynoměr":"Gas meter","Den":"Day","Zdroj":"Source","Metoda":"Method","Žádné uložené záznamy.":"No archived records.",
  "Předpis a předpokládaná platba nezvyšují skutečně zaplacenou částku.":"Prescribed and assumed payments do not increase actual payments.",
  "Datum":"Date","Ověření":"Verification","Doklad":"Document","Do výlučně":"To exclusive","Náklad Kč":"Cost CZK","Dokladové saldo Kč":"Invoice result CZK","Ostatní Kč/MWh":"Other CZK/MWh","Kč/měsíc":"CZK/month","Obchodní Kč/MWh":"Commodity CZK/MWh",
  "Starší předpověď zůstává uložená. Přesnost lze hodnotit až za shodné dokončené období a doložené měření.":"Earlier forecasts remain archived. Accuracy requires the same completed period and documented actual measurement.",
  "Používají se přímo MWh dodavatele; žádný převod m³ se nedopočítává. Potvrďte shodný význam a hranice období.":"Uses supplier-reported MWh directly. Confirm matching period boundaries and meaning; no m³ conversion is inferred.",
  "Období snapshotu":"Snapshot period","Faktura":"Invoice",
  "Zápisy jsou místní evidence v HA. Časy odečtů zadávejte s výslovným UTC posunem. Pole bez údaje ponechte prázdná.":"Changes affect local HA records. Enter reading times with an explicit UTC offset. Leave unknown fields empty.",
  "Prázdné pole zachová údaj. Předpis a skutečná úhrada se ukládají odděleně; vyšší úhrada je povolena.":"Empty fields preserve existing values. Prescribed and actual payments are separate; overpayments are allowed.",
  "Použít stejný předpis pro měsíce":"Use the same prescribed amount for all months","Nevybráno":"Not selected",
  "Segment (prázdné = číslo plynoměru)":"Segment (empty = meter number)","ID opravovaného odečtu (volitelné)":"Superseded reading ID (optional)",
  "ID faktury (volitelné)":"Invoice ID (optional)","ID protistrany převodu (volitelné)":"Counterpart transfer ID (optional)","ID nahrazovaného záznamu (volitelné)":"Superseded record ID (optional)",
  "ID nahrazované sazby (volitelné)":"Superseded tariff ID (optional)","ID nahrazovaného koeficientu (volitelné)":"Superseded conversion ID (optional)",
  "Fakturované m³ (volitelné)":"Invoiced m³ (optional)","Fakturované MWh (volitelné)":"Invoiced MWh (optional)","Přijaté zálohy na faktuře Kč (volitelné)":"Advances listed on invoice CZK (optional)",
  "ID přiloženého dokumentu (volitelné)":"Attached document ID (optional)","ID opravované faktury (volitelné)":"Superseded invoice ID (optional)","Segment / plynoměr":"Segment / gas meter",
  "Souběžný čas ISO 8601 s pásmem":"Synchronous ISO 8601 time with offset","Fyzický stav m³":"Physical reading m³","Stav senzoru m³ ve stejný okamžik":"Sensor reading m³ at the same instant",
  "Import odečtů, faktury a účetního archivu":"Import readings, invoice or accounting archive",
  "XLSX / JSON / ZIP nejvýše 64 MiB; PDF nejvýše 8 MiB. Před importem ověříme identitu vybraného místa.":"XLSX / JSON / ZIP up to 64 MiB; PDF up to 8 MiB. The selected supply point identity is checked before import.",
  "Soukromý export":"Private export","Doklady":"Documents","Audit":"Audit","Žádné uložené originály.":"No archived original documents.","Čas":"Time","Akce":"Action","Oblast":"Section",
  "Připojení a historie":"Connection and history","Stav úlohy:":"Task status:","Záloha a export":"Backup and export","Stáhnout zálohu ZIP":"Download ZIP backup",
  "Moje MND · smlouva a zákaznické údaje":"Moje MND · contract and customer details",
  "Profil a platební přehled se načtou až na vyžádání. Jejich zobrazení nevytváří skutečnou úhradu v účetnictví HA.":"Profile and payment overview are loaded on request. Displaying them does not create actual HA accounting payments.",
  "Zákaznický profil":"Customer profile","Platební přehled MND":"MND payment overview","Smluvní dokumenty":"Contract documents",
  "Dokument se ověří proti aktuálnímu seznamu MND a uloží jako soukromý originál.":"Documents are verified against the current MND list and archived privately.",
  "Odhlásit relaci MND":"Sign out of MND","Odhlásit a zapomenout uložený přístup":"Sign out and forget stored credentials","Přihlášení a nastavení integrace v HA":"Sign in and configure the HA integration",
  "Přidat do horní lišty Overview":"Add views to the Overview tab bar","Jednoduchý přehled a čtecí detaily. Uložení aktualizuje i již vytvořenou MND šablonu a zachová cizí karty. Záloha Overview se před uložením stáhne do vašeho zařízení.":"Main overview and five detail subviews. The preview uses actual registry entities.",
  "Vytvořit náhled":"Create preview","Náhled skutečných dat":"Preview actual data","Zkontrolovat soubor":"Check file","Potvrdit import tohoto souboru":"Confirm import of this file",
  "Částky z PDF jsou pouze návrh. Doklad nejprve uložte a účetní údaje samostatně potvrďte v Editoru.":"PDF amounts are only proposals. Save the document, then confirm accounting values separately in the Editor.",
  "Předpis zálohy MND":"MND current advance","Doporučená záloha MND":"MND recommended advance","Číslo smlouvy":"Contract number","Typ měření":"Measurement type","Roční spotřeba MND (MWh)":"MND annual consumption (MWh)","Převod kreditu do dalšího období":"Transfer credit to another period","Cílové období od":"Target period from","Cílové období do výlučně":"Target period to exclusive","Export odečtů pro interval":"Export readings for a period","Oba dny včetně, nejvýše 366 dní na jeden export. Originál se uloží spolu s odečty.":"Both dates inclusive, up to 366 days per export. Original file and readings are archived together.","Od":"From","Do včetně":"To inclusive","Stáhnout a přijmout odečty MND":"Download and import MND readings","Porovnat s fakturou":"Compare with invoice","Porovnat s dokončeným měřením":"Compare with completed measurement","Význam":"Meaning","Hodnota":"Value","Jednotka":"Unit","Kontext dokladu":"Document context","Podle odečtů":"Actual readings","Odhad minulosti":"Estimated past","Odhad budoucnosti":"Estimated future",
  "Aktuální průtok":"Current flow","Senzor aktuálního průtoku":"Current flow sensor","Platnost reportu průtoku (sekundy)":"Flow report validity (seconds)","Konfigurace odběrného místa":"Supply point configuration","Historie záloh MND":"MND advance history","Vyúčtování MND":"MND invoices","Skutečně zaúčtované úhrady dokladu":"Actual payments allocated to this document","Otevřít zařízení MND v Nastavení":"Open the MND device in Settings","← Zpět na zařízení MND":"← Back to MND device","Zkusit znovu":"Try again","Splatnost":"Due date","Zbývá Kč":"Outstanding CZK","Datum úhrady":"Payment date","Částečné podklady":"Partial evidence",
  "Stáhnout fragment views":"Download views fragment","Přidat do horní lišty":"Add to tab bar","Vypořádání faktur":"Invoice settlements","ID faktury":"Invoice ID","Původní výsledek Kč":"Original result CZK","Zbývá uhradit / vrátit Kč":"Outstanding payment / refund CZK","Vyšší vypořádání Kč":"Excess settlement CZK"
});
Object.assign(EN,{
  "Poměr stálých měsíčních plateb podle dnů je orientační. Rozhodující je originální vyúčtování.": "Fixed monthly charges are prorated by calendar days as an estimate. The original invoice is authoritative.",
  "Účetní období MND": "MND billing period",
  "Přehled čeká na načtení období a podkladů MND. Neznámé částky nejsou nulové.": "Waiting for the MND billing period and evidence. Unknown amounts are not zero.",
  "Výsledek originálního vyúčtování": "Original invoice result",
  "Odhad vyúčtování čeká na podklady": "Billing estimate awaits evidence",
  "Očekávaný přeplatek": "Expected surplus",
  "Očekávaný nedoplatek": "Expected deficit",
  "Skutečný odběr MND dosud": "MND actual consumption to date",
  "Odhad odběru celkem": "Estimated total consumption",
  "Známé náklady k odečtu": "Known costs at the reading",
  "Doložená část nákladů": "Documented portion of costs",
  "Odhad nákladů celkem": "Estimated total costs",
  "Uhrazené zálohy": "Paid advances",
  "Plán záloh celkem": "Total planned advances",
  "Za účetní období": "For the billing period",
  "Uhrazené zálohy jsou skutečné platby z MND, nikoli předepsané částky. Známé náklady jsou výpočet z doložené ceny a odběru; originální vyúčtování má přednost.": "Paid advances are actual MND payments, separate from prescriptions. Known costs use documented prices and consumption; original invoices take precedence.",
  "Spotřeba MND k odečtu": "MND consumption at the reading",
  "Novější měření HA je samostatně v měsíčních sloupcích.": "Newer HA measurements appear separately in the monthly bars.",
  "Náklady čekají na ověření originálního ceníku. Platby už jsou dostupné.": "Costs await verification of the original price list. Payments are available.",
  "Odhad používá prognózu MND a doložený ceník. Budoucí regulované ceny zatím vycházejí z posledních známých sazeb.": "The estimate uses the MND forecast and documented price list. Future regulated prices assume the latest known rates.",
  "Historie úhrad není úplná. Zobrazený součet obsahuje jen doložené platby.": "Payment history is incomplete. The sum includes documented payments only.",
  "Originální faktura má přednost. Zbytek nákladů zatím nelze bezpečně oddělit.": "The original invoice takes precedence. Remaining costs cannot yet be separated reliably.",
  "Období faktury přesahuje vybrané účetní období. Částku nerozdělujeme odhadem.": "The invoice crosses the selected billing period. Its amount is not prorated.",
  "Náklady a zálohy za účetní období": "Costs and advances for the billing period",
  "Odhad nákladů": "Estimated costs",
  "Zaplacené zálohy": "Paid advances",
  "Plán záloh": "Planned advances",
  "Dnes": "Today",
  "údaje chybí": "data missing",
  "Údaje chybí": "Data missing",
  "Čárkovaná spojnice ukazuje celkový výhled MND, nikoli doloženou měsíční předpověď. Platby mají skutečné datum úhrady. Předpis není platba.": "The dashed line illustrates the MND total forecast; it is not a documented monthly forecast. Payments use actual receipt dates. Prescriptions are separate.",
  "Měsíční odběr podle měření HA": "Monthly consumption measured by HA",
  "Úplný měsíc": "Complete month",
  "Neúplný měsíc": "Partial month",
  "úplný měsíc": "complete month",
  "neúplný měsíc": "partial month",
  "Oranžové sloupce obsahují pouze známou část měsíce. Chybějící data nejsou nulová spotřeba. Celkový odběr pro vyúčtování přebírá MND; jeho souhrn nemusí odpovídat součtu sloupců HA.": "Orange bars contain the known portion of each month. Missing data is not zero consumption. Billing uses the MND consumption total, which may differ from the HA bars.",
  "Naměřeno HA v období": "HA measurement in this period",
  "Odečet MND:": "MND reading:",
  "Průtok:": "Flow:",
  "aktuální": "current",
  "zastaralý report": "stale report",
  "nedostupný": "unavailable",
  "Historický senzor objemu nebo pulsů": "Historical volume or pulse sensor",
  "Objem jednoho pulsu (m³)": "Volume per pulse (m³)"
});
const number = (value, unit="",locale="cs-CZ") => value === null || value === undefined ? "—" : `${new Intl.NumberFormat(locale,{maximumFractionDigits:3}).format(value)} ${unit}`;
const table = (rows, columns) => `<div class="scroll"><table><thead><tr>${columns.map(([,label])=>`<th>${esc(label)}</th>`).join("")}</tr></thead><tbody>${rows.map(r=>`<tr>${columns.map(([key])=>`<td>${esc(r[key] ?? "—")}</td>`).join("")}</tr>`).join("") || `<tr><td colspan="${columns.length}">Žádné uložené záznamy.</td></tr>`}</tbody></table></div>`;
Object.assign(EN, {
  "Náš výpočet podle odečtů a měření HA": "Our calculation using readings and HA measurements",
  "Náš výpočet z prognózy spotřeby MND": "Our calculation using MND’s consumption forecast",
  "Použitý odečet MND": "MND reading used",
  "Výpočet zahrnuje měření do": "Measurements included through",
  "Fyzický odečet v": "Physical reading at",
  "Podklady MND načteny": "MND data fetched",
  "Odhad spotřeby celkem": "Total estimated consumption",
  "Nový odečet čeká na ověřený čas": "New reading awaits a verified time",
  "Zadaný stav nesouhlasí s odečtem MND": "Entered reading conflicts with MND",
  "Doplnit přesný čas fyzického odečtu": "Add the time of the physical reading",
  "Přírůstek po daném čase nebyl ověřen. Zbývající čas je v odhadu.": "The increment after this time could not be verified and is included in the forecast.",
  "Přihlaste se znovu k MND. Zobrazeny jsou poslední dostupné podklady.": "Sign in to MND again. The last available data is shown.",
  "Načtení některých podkladů MND se nezdařilo.": "Some MND data could not be fetched.",
  "Srovnání mezi fyzickými odečty": "Comparison between physical readings",
  "Fyzický přírůstek": "Physical consumption",
  "Měření HA": "HA measurement",
  "HA minus fyzický přírůstek": "HA minus physical consumption",
  "Časové hranice nebo pokrytí měření nejsou úplné.": "Time boundaries or measurement coverage are incomplete.",
  "Rozpětí obsahuje nejistotu hraničních dnů.": "The range includes uncertainty on the days of the readings.",
  "Přepočteno": "Calculated at",
  "Proč se výsledky liší?": "Why do the estimates differ?"
});
Object.assign(EN, {
  "Kontrola plynoměru a čítače HA": "Check gas meter against HA counter",
  "Zadejte fyzický stav a čas odečtu. Integrace dohledá report nakonfigurovaného čítače v rozmezí dvou minut.": "Enter the physical reading and its time. The integration looks for a report from the configured counter within two minutes.",
  "Použít aktuální čas": "Use current time",
  "Uložit kontrolní bod": "Save check point",
  "Čas fyzického odečtu": "Physical reading time",
  "Čas reportu HA": "HA report time",
  "Fyzický stav": "Physical meter reading",
  "Fyzický stav m³": "Physical meter reading (m³)",
  "Stav čítače HA": "HA counter reading",
  "Časové spárování": "Time alignment",
  "Přesný čas": "Exact time",
  "Shodný stav před a po odečtu": "Same counter state before and after the reading",
  "Nejbližší report, orientační": "Nearest report, approximate",
  "Pulsy": "pulses",
  "Uložte dva kontrolní body stejného plynoměru.": "Save two check points for the same gas meter.",
  "Přírůstek plynoměru": "Physical meter consumption",
  "Přírůstek čítače HA": "HA counter consumption",
  "Rozdíl HA minus plynoměr": "Difference: HA minus physical meter",
  "Úplné vnitřní dny bez doloženého pokrytí": "Full intervening days without confirmed coverage",
  "Výsledek je orientační. Časy reportů se liší nebo historie obsahuje mezery či známky výpadku.": "This is approximate. Report times differ, or the history has gaps or signs of an outage.",
  "Přírůstky vycházejí ze spárovaných stavů. Dostupná historie může zachytit jen zaznamenané výpadky a resety.": "Consumption uses the paired readings. Available history can only show recorded outages and resets.",
  "Čítač mezi body klesl nebo byl resetován. Rozdíl nelze spolehlivě určit.": "The counter decreased or reset between the points. The difference cannot be calculated reliably.",
  "Body mají jiné měřidlo, zdroj, jednotku nebo převod.": "The points have a different meter, source, unit or conversion factor.",
  "Časy obou reportů nelze chronologicky oddělit.": "The two reports cannot be ordered into distinct times.",
  "Fyzický stav na druhém bodě je nižší.": "The second physical reading is lower.",
  "Historii čítače se nepodařilo vyhodnotit.": "The counter history could not be evaluated.",
  "V okolí odečtu chybí použitelný report čítače v okně ±2 minuty.": "No usable counter report was found within two minutes of the reading.",
  "V nastavení místa vyberte zdroj historie nebo čítač objemu a segment měřidla.": "Select a historical source or volume counter and a meter segment in the supply point settings.",
  "Zadané číslo neodpovídá plynoměru MND pro tento segment.": "The entered number does not match the MND gas meter for this segment.",
  "tento čas už má uložený kontrolní bod": "a check point already exists at this time",
  "Kontrolní bod byl uložen.": "Check point saved.",
  "Otevřít kontrolu v konfiguraci místa": "Open check in supply point configuration"
});
const field = (name,label,type="text",options) => ({name,label,type,options});
Object.assign(EN,{
  "Elektrická spotřeba plynového kotle":"Gas boiler electricity monitoring",
  "Zobrazovat elektrickou spotřebu kotle":"Show boiler electricity consumption",
  "Senzor elektrického příkonu":"Electric power sensor",
  "Kumulativní elektrická energie (volitelné)":"Cumulative electricity sensor (optional)",
  "Požadavek na topení (volitelné)":"Heating demand entity (optional)",
  "Platnost reportu kotle (sekundy)":"Boiler report validity (seconds)",
  "Náhled vybraných zdrojů":"Selected sources preview",
  "Právě teď":"Right now","Kotel":"Boiler","Plyn dnes":"Gas today",
  "Plyn tento měsíc":"Gas this month","Podrobnosti spotřeby":"Consumption details",
  "Podrobnosti účetnictví":"Accounting details","Jak se počítá":"How it is calculated",
  "Odečet MND":"MND reading","Elektrický příkon kotle":"Boiler electric power",
  "Známá část měření HA; data do":"Known HA measurements; data through",
  "Plyn za posledních sedm dní":"Gas over the last seven days",
  "Pro sedmidenní graf zatím chybí měření HA.":"HA measurements for the seven-day chart are not available yet.",
  "Oranžová ukazuje pouze známou část dne. Mezery nejsou nulová spotřeba.":"Orange shows the known part of a day. Missing data is not zero consumption.",
  "úplný den":"complete day","neúplný den":"partial day",
  "Elektrická spotřeba kotle":"Boiler electricity consumption",
  "Celkový stav elektroměru kotle":"Boiler cumulative electricity reading",
  "Elektřina dnes":"Electricity today","Elektřina tento měsíc":"Electricity this month",
  "Známá část; data do":"Known part; data through","Dnes":"Today","Tento měsíc":"This month",
  "Průtok a provoz kotle – 24 hodin":"Gas flow and boiler operation – 24 hours",
  "Průtok plynu – 24 hodin":"Gas flow – 24 hours",
  "Požadavek topení zapnutý":"Heating demand on","Požadavek topení vypnutý":"Heating demand off",
  "Požadavek topení nedostupný":"Heating demand unavailable",
  "Otevřít historii v Home Assistantu":"Open history in Home Assistant",
  "Graf historie není dostupný.":"History chart is unavailable.",
  "Vyberte senzor elektrického příkonu kotle.":"Select the boiler electric power sensor.",
  "Vybraný zdroj kotle není dostupný v registru nebo stavech HA.":"The selected boiler source is unavailable in the HA registry or states.",
  "Příkon kotle vyžaduje senzor ve W nebo kW.":"Boiler electric power requires a sensor in W or kW.",
  "Elektrická energie vyžaduje Wh/kWh a kumulativní třídu total nebo total_increasing.":"Electricity requires Wh/kWh and a total or total_increasing state class.",
  "Požadavek topení musí být climate, switch nebo binary_sensor.":"Heating demand must be a climate, switch, or binary_sensor entity.",
  "Platnost reportu kotle musí být 30 až 86 400 sekund.":"Boiler report validity must be between 30 and 86,400 seconds.",
  "Zásuvka měří celý připojený kotel včetně elektroniky a čerpadla. Elektřina je oddělená od plynu a vyúčtování MND.":"The socket measures the connected boiler including electronics and pump. Electricity is separate from gas and MND billing.",
  "Požadavek termostatu není samostatným důkazem hoření. Rozdílné jednotky mají samostatné grafy se stejnou časovou osou.":"Thermostat demand alone does not prove combustion. Different units use separate charts on the same time axis.",
  "Vlastní odhad vychází z odečtů a měření HA, výhled MND z prognózy dodavatele. Podrobnosti a předpoklady najdete v účetnictví. Elektřina kotle se nezapočítává.":"The own estimate uses readings and HA measurements; the MND estimate uses the supplier forecast. See accounting for assumptions. Boiler electricity is excluded."
});
Object.assign(EN,{
  "Měření a kotel":"Metering and boiler","Platby a zálohy":"Payments and advances",
  "Ceny a vyúčtování":"Prices and invoices","Měsíční zálohy a úhrady":"Monthly advances and payments",
  "Vyberte, co chcete upravit. Změny se uloží až tlačítkem v otevřeném formuláři.":"Choose what to edit. Changes are saved only with the button in the open form.",
  "Účetní období, plynoměr, senzor objemu a průtoku.":"Billing period, gas meter, volume and flow sensors.",
  "Volitelné měření elektřiny kotle; zásuvku ani termostat neovládá.":"Optional boiler electricity measurement; does not control the socket or thermostat.",
  "Zapište stav plynoměru a skutečný čas včetně UTC posunu.":"Enter the gas meter reading and actual time including the UTC offset.",
  "Propojte fyzický odečet a stav senzoru ve stejný okamžik.":"Match the physical reading and sensor value at the same instant.",
  "Měsíční předpisy a skutečné úhrady za nastavené období.":"Monthly prescriptions and actual payments for the configured period.",
  "Jednotlivá úhrada, předpis nebo vrácený přeplatek.":"An individual payment, prescription or refunded surplus.",
  "Převeďte doložený kredit mezi účetními obdobími.":"Transfer documented credit between billing periods.",
  "Doložené ceny, jejich platnost, DPH a stálé platby.":"Documented prices, validity, VAT and fixed charges.",
  "Koeficient kWh/m³ a období, pro které platí.":"The kWh/m³ factor and its validity period.",
  "Potvrďte účetní údaje podle originálního dokladu.":"Confirm accounting values against the original document."
});
const COMMON_PERIOD = [field("from","Od (včetně)","date"),field("to","Do (bez tohoto dne)","date")];
const FORMS = [
  {section:"boiler",title:"Elektrická spotřeba plynového kotle",fields:[
    field("boiler_enabled","Zobrazovat elektrickou spotřebu kotle","checkbox"),
    field("boiler_power_entity","Senzor elektrického příkonu","power"),
    field("boiler_energy_entity","Kumulativní elektrická energie (volitelné)","energy"),
    field("boiler_demand_entity","Požadavek na topení (volitelné)","demand"),
    field("boiler_max_age","Platnost reportu kotle (sekundy)","decimal")
  ]},
  {section:"settings",title:"Období a zdroj měření",fields:[field("name","Název místa"),field("period_from","Začátek období","date"),field("period_to","Konec období (výlučně)","date"),field("opening_credit","Počáteční kredit / dluh (Kč)","decimal"),field("payments_complete","Úplnost skutečných úhrad potvrzena","checkbox"),field("allow_linear","Povolit odhad rozdělení podle dnů","checkbox"),field("source_mode","Místní zdroj","select",["manual","sensor"]),field("source_entity","Kumulativní senzor m³","sensor"),field("flow_entity","Senzor aktuálního průtoku","flow"),field("flow_max_age","Platnost reportu průtoku (sekundy)","decimal"),field("history_source_entity","Historický senzor objemu nebo pulsů","history"),field("history_unit_m3","Objem jednoho pulsu (m³)","decimal"),field("history_link_confirmed","Potvrzuji, že historický i aktuální senzor měří stejný plynoměr","checkbox"),field("segment","Identita segmentu / plynoměru")]},
  {section:"readings",title:"Ruční fyzický odečet",fields:[field("meter","Číslo plynoměru"),field("segment","Segment (prázdné = číslo plynoměru)"),field("value","Kumulativní stav (m³)","decimal"),field("observed_at","Skutečný čas ISO 8601 včetně pásma"),field("note","Poznámka"),field("supersedes","ID opravovaného odečtu (volitelné)")]},
  {section:"events",title:"Platba / předpis / vratka",fields:[field("role","Druh","select",["payment","prescribed","assumed_paid","refund","credit","debit","transfer_in","transfer_out"]),field("amount","Částka Kč","decimal"),field("date","Datum události","date"),...COMMON_PERIOD,field("invoice","ID faktury (volitelné)"),field("counterpart","ID protistrany převodu (volitelné)"),field("supersedes","ID nahrazovaného záznamu (volitelné)"),field("note","Poznámka")]},
  {section:"transfer",title:"Převod kreditu do dalšího období",fields:[field("amount","Částka Kč","decimal"),field("date","Datum události","date"),...COMMON_PERIOD,field("target_from","Cílové období od","date"),field("target_to","Cílové období do výlučně","date"),field("invoice","ID faktury (volitelné)"),field("note","Poznámka")]},
  {section:"tariffs",title:"Smluvní cenový úsek",fields:[field("name","Název"),...COMMON_PERIOD,field("commodity","Obchodní Kč/MWh","decimal"),field("other","Ostatní variabilní Kč/MWh","decimal"),field("fixed","Stálé Kč/měsíc","decimal"),field("includes_vat","Ceny zahrnují DPH","checkbox"),field("vat_percent","DPH % u cen bez DPH","decimal"),field("all_components_known","Všechny složky doloženy","checkbox"),field("prorate_fixed","Potvrzen poměr neúplného měsíce podle dnů","checkbox"),field("role","Role","select",["current","subsequent","alternative"]),field("evidence","Zdroj ceny"),field("supersedes","ID nahrazované sazby (volitelné)")]},
  {section:"conversions",title:"Převod objemu na energii",fields:[...COMMON_PERIOD,field("kwh_per_m3","kWh/m³","decimal"),field("estimated","Orientační koeficient (odhad)","checkbox"),field("evidence","Faktura / zdroj koeficientu"),field("supersedes","ID nahrazovaného koeficientu (volitelné)")]},
  {section:"invoices",title:"Potvrzení vyúčtování",fields:[field("number","Číslo dokladu"),...COMMON_PERIOD,field("cost","Celkové náklady Kč","decimal"),field("result","Výsledek Kč: + přeplatek / − nedoplatek","decimal"),field("volume_m3","Fakturované m³ (volitelné)","decimal"),field("energy_mwh","Fakturované MWh (volitelné)","decimal"),field("included_advances","Přijaté zálohy na faktuře Kč (volitelné)","decimal"),field("artifact","ID přiloženého dokumentu (volitelné)"),field("supersedes","ID opravované faktury (volitelné)"),field("confirmed","Potvrzuji opsané údaje z dokladu","checkbox")]},
  {section:"meter_check",title:"Kontrola plynoměru a čítače HA",fields:[field("meter","Číslo plynoměru"),field("physical","Fyzický stav m³","decimal"),field("at","Skutečný čas ISO 8601 včetně pásma")]},
  {section:"calibration",title:"Souběžná kalibrace senzoru",fields:[field("segment","Segment / plynoměr"),field("at","Souběžný čas ISO 8601 s pásmem"),field("physical","Fyzický stav m³","decimal"),field("sensor","Stav senzoru m³ ve stejný okamžik","decimal"),field("note","Poznámka")]}
];

class MndSurface extends Base {
  constructor(){super();this._admin=false;if(this.attachShadow)this.attachShadow({mode:"open"});this._tab="overview";this._message="";this._busy=false;this._request=0;}
  set hass(value){this._hass=value;this.toggleAttribute?.("dark",Boolean(value?.themes?.darkMode));if(!this._loaded && this.isConnected)this.load();else this.updateLiveMetrics();}
  connectedCallback(){
    if(this._hass&&!this._loaded)this.load();
    else if(this._loaded)void this.mountHistory();
    // Živé metriky nemění formulář ani fokus. Účetní data se načtou zvlášť;
    // samotné držení fokusu tlačítka už nezastaví obnovování dat.
    if(!this._timer)this._timer=setInterval(()=>{if(!this._busy&&this._tab!=="editor")this.load({background:true});},30000);
    if(!this._liveTimer)this._liveTimer=setInterval(()=>this.updateLiveMetrics(),1000);
  }
  disconnectedCallback(){this._request++;this._loaded=false;clearInterval(this._timer);clearInterval(this._liveTimer);this._timer=null;this._liveTimer=null;this._historyMountHost=null;this._historyCard=null;}
  number(value,unit=""){return number(value,(this._hass?.language||"cs").startsWith("en")&&unit==="Kč"?"CZK":unit,(this._hass?.language||"cs").startsWith("en")?"en-GB":"cs-CZ");}
  async command(action,payload={}){
    /* Odpověď původního místa se po přepnutí nesmí vložit do nového formuláře.
     * Odeslaná mutace stále patří původnímu explicitnímu entry/place. */
    const entry=this._entry,place=this._place;
    let timer;let result;try{result=await Promise.race([this._hass.callWS({type:DOMAIN+"/command",action,entry_id:entry,place,payload}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error("request_timeout")),45000);})]);}finally{clearTimeout(timer);}
    if(action!=="entries"&&(entry!==this._entry||place!==this._place))throw new Error("selection_changed");
    return result;
  }
  async load({force=false,background=false}={}){
    if(!this._hass || (this._loading&&!force))return;
    const request=++this._request;this._loading=request;
    try{
      const entries=background?this._entries:await this.command("entries");if(request!==this._request)return;
      const query=new URLSearchParams(globalThis.location?.search);
      this._entries=entries;this._entry=this._config?.entry_id || this._entry || query.get("entry_id") || (entries.length===1?entries[0].id:null);
      if(!this._entry){this._loaded=true;this._message=entries.length?"Vyberte účet":"Nejprve přidejte integraci v Nastavení → Zařízení a služby.";this.render();return;}
      const summary=background?this._summary:await this.command("summary");if(request!==this._request)return;
      this._summary=summary;this._place=this._config?.place || this._place || query.get("place") || summary.places[0]?.id;
      if(!this._queryApplied){
        this._tab=this._config?.tab || query.get("tab") || this._tab;
        // Odkaz jen otevře odpovídající úlohu a pole. Nikdy nevyplňuje data
        // ani nevolá edit; povolené cíle pocházejí z definic formulářů.
        const section=query.get("section");const form=FORMS.find(f=>f.section===section);
        if(this._admin&&(form||section==="advances")){
          this._editorOpen=section;
          this._editorFocus=form?.fields.some(f=>f.name===query.get("field"))?query.get("field"):null;
        }
        this._queryApplied=true;
      }
      if(this._place)this._detail=await this.command("detail");if(request!==this._request)return;
      this._loaded=true;this._failed=false;this._message="";
      if(background&&this.shadowRoot.activeElement){this.updateLiveMetrics();this.backgroundLoadError("");}else this.render();
    }catch(error){if(request!==this._request)return;this._failed=true;this._loaded=true;this._message=this.errorText(error);if(background&&this.shadowRoot.activeElement){this.updateLiveMetrics();this.backgroundLoadError(this._message);}else this.render();}
    finally{if(this._loading===request)this._loading=false;}
  }
  backgroundLoadError(message){
    /* Ani chyba periodického načtení nesmí přepsat rozepsané pole nebo
     * zaměřený prvek. Neinteraktivní upozornění zanikne po úspěšné obnově;
     * běžný ruční retry nadále používá standardní stav komponenty. */
    const main=this.shadowRoot.querySelector("main");if(!main)return;
    let notice=this.shadowRoot.getElementById("background-load-error");
    if(!message){notice?.remove();return;}
    if(!notice){notice=document.createElement("div");notice.id="background-load-error";notice.className="notice error";notice.setAttribute("role","status");main.prepend(notice);}
    notice.textContent=message;
  }
  errorText(error){
    /* Číslo z odmítnutého WS požadavku samo nevysvětluje chybu. Nezobrazujeme
     * surovou odpověď ani zákaznické hodnoty; opakování zůstává dostupné. */
    const code=String(error?.code||error?.message||"request_failed");
    const labels={request_timeout:"Požadavek překročil časový limit.",entry_not_loaded:"Integrace není načtena. Ověřte její stav v Nastavení.",portal_auth_required:"Přihlášení MND vypršelo. Obnovte je v konfiguraci místa.",selection_changed:"Výběr odběrného místa se změnil.",portal_http_400:"MND odmítlo parametry požadavku.",portal_unavailable:"Portál MND není dostupný.",boiler_power_required:"Vyberte senzor elektrického příkonu kotle.",boiler_source_unavailable:"Vybraný zdroj kotle není dostupný v registru nebo stavech HA.",incompatible_boiler_sensor:"Příkon kotle vyžaduje senzor ve W nebo kW.",incompatible_boiler_energy:"Elektrická energie vyžaduje Wh/kWh a kumulativní třídu total nebo total_increasing.",incompatible_boiler_demand:"Požadavek topení musí být climate, switch nebo binary_sensor.",invalid_boiler_max_age:"Platnost reportu kotle musí být 30 až 86 400 sekund."};
    Object.assign(labels, {
      meter_check_report_missing:"V okolí odečtu chybí použitelný report čítače v okně ±2 minuty.",
      meter_check_source_missing:"V nastavení místa vyberte zdroj historie nebo čítač objemu a segment měřidla.",
      meter_check_meter_mismatch:"Zadané číslo neodpovídá plynoměru MND pro tento segment.",
      duplicate_meter_check:"tento čas už má uložený kontrolní bod"
    });
    return labels[code]?this.text(labels[code]):"Požadavek se nepodařilo dokončit. Zkuste jej opakovat. ("+(/^[a-zA-Z0-9_]{1,80}$/.test(code)?code:"request_failed")+")";
  }
  async run(action){if(this._busy)return;this._busy=true;this._failed=false;this._message="";try{await action();}catch(error){this._failed=true;this._message=this.errorText(error);}finally{this._busy=false;this.render();}}
  editorUrl(section="",field="",tab="editor"){
    /* Parametry nesou explicitní účet a místo, takže odkaz neotevře jiné
     * odběrné místo. Starší uložené karty dostanou stejný bezpečný fallback
     * jako nový generátor; nepřijímáme externí ani javascriptové adresy. */
    const fallback="/mnd-tariff-accounting?"+new URLSearchParams({entry_id:this._entry,place:this._place,tab});
    const configured=this._config?.editor_url;
    const url=new URL(typeof configured==="string"&&configured.startsWith("/mnd-tariff-accounting?")?configured:fallback,"http://mnd.local");
    url.searchParams.set("tab",tab);
    if(section)url.searchParams.set("section",section);
    if(field)url.searchParams.set("field",field);
    return url.pathname+url.search;
  }
  configurationHelp(){
    if(!this._detail?.place)return "";
    // Běžný přehled hlásí pouze problém živého měření. Nevyplněné období
    // volitelné vlastní evidence není chybou dodavatelského přehledu MND.
    const missingFlow=this.liveMetrics().flow.value===null;
    if(!missingFlow)return "";
    return `<details class="configuration-help"><summary>${this.text("Nedostupné měření průtoku")}</summary><p>${this.text("Zdroj průtoku nemá platný aktuální údaj. Chybějící údaj není nulový odběr.")}</p><p><a href="${esc(this.editorUrl("settings","flow_entity"))}">${this.text("Zkontrolovat zdroj průtoku")}</a></p></details>`;
  }
  ownRecordsHelp(){
    /* Pouze editor vysvětluje dobrovolné ruční výpočty. Informace se zobrazí
     * i při vyplněném období, aby nevznikal dojem, že jde o import z MND.
     * Odkazy pouze navigují; nepřebírají období ani neúčtují platby podruhé.
     */
    return `<details class="configuration-help own-records-help"><summary>${this.text("Vlastní evidence (volitelné)")}</summary><p>${this.text("Pro přehled MND nemusíte nic vyplňovat. Období a zaplacené zálohy se zobrazují z načtených údajů MND.")}</p><p>${this.text("Vlastní evidence slouží jen pro ručně zadané platby, ceny, faktury a vlastní výpočet salda. Pokud ji chcete používat, nastavte její období. Zálohy MND znovu neopisujte.")}</p><p><a href="${esc(this.editorUrl("settings","period_from"))}">${this.text("Nastavit období vlastní evidence")}</a> · <a href="${esc(this.editorUrl("","","accounting")+"#mnd-advances")}">${this.text("Zobrazit zálohy MND")}</a></p></details>`;
  }
  editorMarkup(){
    /* Editor ukazuje nejprve účel jednotlivých úloh, nikoli všechna pole.
     * Formuláře zůstávají v DOM i po sbalení: rozepsané hodnoty ani výběry
     * zdrojů se při otevření jiné úlohy neztrácejí a nic se neodesílá.
     * Nativní details/summary funguje klávesnicí i na mobilu; společné name
     * dovolí otevřít jednu úlohu. Otevřenou úlohu render obnoví i po chybě
     * nebo uložení, zatímco dosavadní validace a revize zápisů zůstávají.
     */
    const descriptions={
      settings:"Plynoměr, senzory objemu a průtoku; období pouze pro volitelnou vlastní evidenci.",
      boiler:"Volitelné měření elektřiny kotle; zásuvku ani termostat neovládá.",
      readings:"Zapište stav plynoměru a skutečný čas včetně UTC posunu.",
      meter_check:"Zadejte fyzický stav a čas odečtu. Integrace dohledá report nakonfigurovaného čítače v rozmezí dvou minut.",
      calibration:"Propojte fyzický odečet a stav senzoru ve stejný okamžik.",
      advances:"Měsíční předpisy a skutečné úhrady za nastavené období.",
      events:"Jednotlivá úhrada, předpis nebo vrácený přeplatek.",
      transfer:"Převeďte doložený kredit mezi účetními obdobími.",
      tariffs:"Doložené ceny, jejich platnost, DPH a stálé platby.",
      conversions:"Koeficient kWh/m³ a období, pro které platí.",
      invoices:"Potvrďte účetní údaje podle originálního dokladu."
    };
    const groups=[
      ["Měření a kotel",["settings","boiler","readings","meter_check","calibration"]],
      ["Platby a zálohy",["advances","events","transfer"]],
      ["Ceny a vyúčtování",["tariffs","conversions","invoices"]]
    ];
    const item=key=>{
      const form=FORMS.find(f=>f.section===key);
      const content=key==="advances"?this.advancesMarkup():this.formMarkup(form);
      if(!content)return "";
      const title=key==="advances"?"Měsíční zálohy a úhrady":key==="settings"?"Měření a vlastní evidence":form.title;
      return `<details class="editor-item" name="mnd-editor" data-editor-section="${key}" ${this._editorOpen===key?"open":""}><summary><span><strong>${esc(this.text(title))}</strong><span class="editor-description">${esc(this.text(descriptions[key]))}</span></span></summary>${content}</details>`;
    };
    return `<p class="muted editor-intro">${this.text("Vyberte, co chcete upravit. Změny se uloží až tlačítkem v otevřeném formuláři.")}</p>${this.configurationHelp()}${this.ownRecordsHelp()}<div class="editor-groups">${groups.map(([title,keys])=>`<div class="editor-group"><h2>${esc(this.text(title))}</h2>${keys.map(item).join("")}</div>`).join("")}</div>`;
  }
  formMarkup(form){const settings=this._detail?.place.settings || {};return `<form data-section="${form.section}"><h3>${form.title}</h3>${form.fields.map(f=>{
    const entered=form.section==="meter_check"&&this._meterDraft?.entry===this._entry&&this._meterDraft?.place===this._place?this._meterDraft.values[f.name]:undefined;
    const value=entered??((["settings","boiler"].includes(form.section)||f.name==="segment")?settings[f.name]:(form.section==="invoices"&&f.name==="artifact"?this._invoiceArtifact:""));let input;
    if(f.type==="checkbox")input=`<input name="${f.name}" type="checkbox" ${value?"checked":""}> ${esc(f.label)}`;
    else if(f.type==="select")input=`${esc(f.label)}<select name="${f.name}">${f.options.map(o=>`<option value="${o}" ${value===o?"selected":""}>${esc(o)}</option>`).join("")}</select>`;
    else if(["power","energy","demand"].includes(f.type)){
      const candidates=Object.values(this._hass.states||{}).filter(s=>f.type==="demand"?["switch","binary_sensor","climate"].includes(s.entity_id.split(".")[0]):s.entity_id.startsWith("sensor.")&&(f.type==="power"?["W","kW"].includes(s.attributes.unit_of_measurement):["Wh","kWh"].includes(s.attributes.unit_of_measurement)&&["total","total_increasing"].includes(s.attributes.state_class)));
      // Výpadek nesmí formulářem tiše smazat uložený výběr.
      if(value&&!candidates.some(s=>s.entity_id===value))candidates.push({entity_id:value,attributes:{friendly_name:value}});
      input=`${esc(f.label)}<select name="${f.name}"><option value="">Nevybráno</option>${candidates.map(s=>`<option value="${esc(s.entity_id)}" ${value===s.entity_id?"selected":""}>${esc(s.attributes.friendly_name||s.entity_id)}</option>`).join("")}</select>`;
    }
    else if(f.type==="flow")input=`${esc(f.label)}<select name="${f.name}"><option value="">Nevybráno</option>${Object.values(this._hass.states||{}).filter(s=>["m³/h","m3/h","L/min","l/min","L/h","l/h","m³/s","m3/s"].includes(s.attributes.unit_of_measurement)).map(s=>`<option value="${esc(s.entity_id)}" ${value===s.entity_id?"selected":""}>${esc(s.attributes.friendly_name||s.entity_id)}</option>`).join("")}</select>`;
    else if(["sensor","history"].includes(f.type))input=`${esc(f.label)}<select name="${f.name}"><option value="">Nevybráno</option>${Object.values(this._hass.states || {}).filter(s=>(f.type==="history"?["m³","m3","pulse","pulses","imp"]:["m³","m3"]).includes(s.attributes.unit_of_measurement)&&["total","total_increasing"].includes(s.attributes.state_class)).map(s=>`<option value="${esc(s.entity_id)}" ${value===s.entity_id?"selected":""}>${esc(s.attributes.friendly_name || s.entity_id)}</option>`).join("")}</select>`;
    else input=`${esc(this.text(f.label))}<input name="${f.name}" type="${f.type==="date"?"date":"text"}" ${f.type==="decimal"?'inputmode="decimal"':""} ${form.section==="meter_check"?"required":""} value="${esc(value)}">`;
    return `<label>${input}</label>`;}).join("")}${form.section==="boiler"?`<p class="muted">${this.text("Zásuvka měří celý připojený kotel včetně elektroniky a čerpadla. Elektřina je oddělená od plynu a vyúčtování MND.")}</p><p data-boiler-preview aria-live="polite"></p>`:""}${form.section==="meter_check"?`<button id="meter-check-now" type="button">${this.text("Použít aktuální čas")}</button> `:""}<button class="primary" type="submit">${this.text(form.section==="meter_check"?"Uložit kontrolní bod":"Uložit do evidence HA")}</button></form>`;}
  text(value){return (this._hass?.language||"cs").startsWith("en")?(EN[value]||value):value;}
  dateText(value,time=false,seconds=false){
    if(!value)return "—";
    const d=new Date(String(value).includes("T")?value:String(value)+"T12:00:00Z");
    if(!Number.isFinite(d.getTime()))return "—";
    return new Intl.DateTimeFormat((this._hass?.language||"cs").startsWith("en")?"en-GB":"cs-CZ",{
      day:"numeric",month:"numeric",year:"numeric",...(time?{hour:"2-digit",minute:"2-digit",...(seconds?{second:"2-digit"}:{})}:{}),
      ...(this._hass?.config?.time_zone?{timeZone:this._hass.config.time_zone}:{})
    }).format(d);
  }
  billingSummary(){
    const b=this._detail?.result.billing;
    if(!b?.from)return `<section><h2>Účetní období MND</h2><p>Přehled čeká na načtení období a podkladů MND. Neznámé částky nejsou nulové.</p></section>`;
    const balance=b.forecast_balance_czk;
    const label=b.confirmed_invoice?"Výsledek originálního vyúčtování":balance==null?"Odhad vyúčtování čeká na podklady":Number(balance)>=0?"Očekávaný přeplatek":"Očekávaný nedoplatek";
    const rows=[["Skutečný odběr MND dosud",b.actual_mwh,"MWh"],["Odhad odběru celkem",b.forecast_mwh,"MWh"],[b.known_cost_complete?"Známé náklady k odečtu":"Doložená část nákladů",b.known_cost_czk,"Kč"],["Odhad nákladů celkem",b.forecast_cost_czk,"Kč"],["Uhrazené zálohy",b.paid_czk,"Kč"],["Plán záloh celkem",b.planned_czk,"Kč"]];
    return `<section class="billing-summary"><h2>Účetní období MND</h2><p class="period">${this.dateText(b.from)} → ${this.dateText(b.to)}</p>${b.confirmed_invoice?"":`<p class="muted">${this.text("Náš výpočet z prognózy spotřeby MND")}</p>`}<h3>${label}</h3>${balance==null?"":`<p class="balance-value">${this.number(String(balance).replace(/^-/ ,""),"Kč")}</p>`}<table><thead><tr><th>Za účetní období</th><th>Hodnota</th></tr></thead><tbody>${rows.map(([name,value,unit])=>`<tr><td><span>${name}</span></td><td>${this.number(value,unit)}</td></tr>`).join("")}</tbody></table><p class="muted">Uhrazené zálohy jsou skutečné platby z MND, nikoli předepsané částky. Známé náklady jsou výpočet z doložené ceny a odběru; originální vyúčtování má přednost.</p><p class="muted"><span>Poslední odečet MND</span> ${this.dateText(b.actual_through)}. <span>Novější měření HA je samostatně v měsíčních sloupcích.</span></p>${b.invoice_count&&!b.known_cost_complete?`<p class="notice">Originální faktura má přednost. Zbytek nákladů zatím nelze bezpečně oddělit.</p>`:""}${b.warnings?.includes("invoice_boundary_mismatch")?`<p class="notice">Období faktury přesahuje vybrané účetní období. Částku nerozdělujeme odhadem.</p>`:""}${b.warnings?.includes("verified_price_missing")?`<p class="notice">Náklady čekají na ověření originálního ceníku. Platby už jsou dostupné.</p>`:""}${b.warnings?.includes("fixed_calendar_proration_assumed")?`<p class="muted">Poměr stálých měsíčních plateb podle dnů je orientační. Rozhodující je originální vyúčtování.</p>`:""}${b.warnings?.includes("tariff_energy_prorated")?`<p class="muted">${this._hass?.language?.startsWith("en")?"Energy without a daily breakdown is estimated by days per tariff.":"Spotřebu bez denního rozpisu rozdělujeme mezi ceníky odhadem podle počtu dní."}</p>`:""}${b.warnings?.includes("future_regulated_price_assumed")?`<p class="muted">Odhad používá prognózu MND a doložený ceník. Budoucí regulované ceny zatím vycházejí z posledních známých sazeb.</p>`:""}${b.warnings?.includes("payments_partial")?`<p class="notice">Historie úhrad není úplná. Zobrazený součet obsahuje jen doložené platby.</p>`:""}</section>`;
  }
  cashChart(){
    /* Peněžní hodnoty se zde pouze promítají na pixely. Účetní aritmetika
     * a zaokrouhlení zůstávají v Decimal na serveru. Každý bod nese přesný
     * řetězec Kč v popisku. Neznámá série se nikdy nekreslí jako nula. */
    const b=this._detail?.result.billing;
    if(!b?.from||!b?.to)return "";
    const numeric=v=>v==null||v===""||!Number.isFinite(Number(v))?null:Number(v);
    const first=Date.parse(b.from+"T00:00:00Z"),last=Date.parse(b.to+"T00:00:00Z");
    if(!(last>first))return "";
    const own=this._detail?.result.own_billing||{};
    // Vlastní i dodavatelská čára ukazují jen doložené krajní body; ani
    // jedna nesmí vytvářet dojem změřeného průběhu budoucích měsíců.
    const ownSeries=own.status==="estimated"&&own.known_cost_czk!=null&&own.forecast_cost_czk!=null?
      [{date:b.today,value:own.known_cost_czk},{date:b.to,value:own.forecast_cost_czk}]:[];
    const seriesData={...b.series,own_forecast_cost:ownSeries};
    const definitions=[["known_cost","Známé náklady","#ec941b",false],["forecast_cost","Náklady – odhad MND","#2a976c",false],["own_forecast_cost","Vlastní odhad nákladů","#d28aef",false],["paid","Zaplacené zálohy","#6669ad",true],["planned","Plán záloh","#a0a1c2",true]];
    const groups=definitions.map(([key,label,color,step])=>({key,label,color,step,points:(seriesData?.[key]||[]).filter(p=>numeric(p.value)!==null&&Number.isFinite(Date.parse(p.date))).map(p=>({...p,n:numeric(p.value)}))}));
    const maximum=Math.max(1,...groups.flatMap(g=>g.points.map(p=>p.n)))*1.12;
    const x=d=>84+Math.max(0,Math.min(1,(Date.parse(d)-first)/(last-first)))*486;
    const y=n=>234-n/maximum*198;
    const axes=Array.from({length:5},(_,i)=>{const value=maximum*i/4,py=y(value);return `<line x1="84" x2="570" y1="${py}" y2="${py}" stroke="var(--mnd-border)" stroke-dasharray="3 4"/><text x="76" y="${py+6}" text-anchor="end">${esc(new Intl.NumberFormat("cs-CZ",{maximumFractionDigits:0,notation:maximum>10000?"compact":"standard"}).format(value))}</text>`;}).join("");
    const dates=Array.from({length:6},(_,i)=>new Date(first+(last-first)*i/5).toISOString().slice(0,10));
    const labels=dates.map(d=>`<text x="${x(d)}" y="266" text-anchor="middle">${esc(d.slice(5,7)+"/"+d.slice(2,4))}</text>`).join("");
    const series=groups.map(g=>{
      let path="";
      for(const [i,p] of g.points.entries())path+=i?(g.step?` H${x(p.date)} V${y(p.n)}`:` L${x(p.date)} ${y(p.n)}`):`M${x(p.date)} ${y(p.n)}`;
      const dashed=["forecast_cost","own_forecast_cost"].includes(g.key)?"7 6":g.key==="planned"?"3 7":"";
      return `${g.points.length>1?`<path d="${path}" fill="none" stroke="${g.color}" stroke-width="3" ${dashed?`stroke-dasharray="${dashed}"`:""}/>`:""}${g.points.map(p=>`<circle cx="${x(p.date)}" cy="${y(p.n)}" r="4.5" fill="${g.color}" tabindex="0" role="img" aria-label="${esc(this.text(g.label)+": "+this.dateText(p.date)+", "+this.number(p.value,"Kč"))}"><title>${esc(this.text(g.label)+": "+this.dateText(p.date)+" · "+this.number(p.value,"Kč"))}</title></circle>`).join("")}`;
    }).join("");
    const today=x(b.today),marker=`<line x1="${today}" x2="${today}" y1="22" y2="234" stroke="#1396ac" stroke-dasharray="4 4"/><text x="${today}" y="16" text-anchor="middle" fill="#1396ac">Dnes</text>`;
    return `<section class="billing-chart"><h2>Náklady a zálohy za účetní období</h2><p class="axis-unit">Kč</p><svg class="billing-plot" viewBox="0 0 600 288" role="img" aria-label="Náklady a zálohy za účetní období">${axes}${series}${marker}${labels}</svg><div class="chart-legend">${groups.map(g=>`<span><i style="background:${g.color}"></i>${this.text(g.label)}${g.points.length?"":" · "+this.text("údaje chybí")}</span>`).join("")}</div><p class="muted">Čárkované spojnice ukazují pouze krajní body obou odhadů, nikoli doložené měsíční náklady. Platby mají skutečné datum úhrady. Předpis není platba.</p></section>`;
  }
  monthlyChart(){
    const rows=this._detail?.result.billing?.months||[];
    if(!rows.length)return "";
    const values=rows.filter(r=>r.m3!=null&&Number.isFinite(Number(r.m3))).map(r=>Number(r.m3));
    const maximum=Math.max(1,...values)*1.12,step=486/rows.length;
    const y=v=>230-v/maximum*192;
    const axes=Array.from({length:5},(_,i)=>{const value=maximum*i/4,py=y(value);return `<line x1="84" x2="570" y1="${py}" y2="${py}" stroke="var(--mnd-border)" stroke-dasharray="3 4"/><text x="76" y="${py+6}" text-anchor="end">${esc(new Intl.NumberFormat("cs-CZ",{maximumFractionDigits:1}).format(value))}</text>`;}).join("");
    const bars=rows.map((r,i)=>{const px=84+i*step+step*.16,known=r.m3!=null&&Number.isFinite(Number(r.m3)),value=known?Number(r.m3):null;
      const label=r.month.slice(5,7)+"/"+r.month.slice(2,4),description=label+": "+(known?this.number(r.m3,"m³"):this.text("Údaje chybí"))+" · "+this.text(r.complete?"úplný měsíc":"neúplný měsíc");
      return `<g tabindex="0" role="img" aria-label="${esc(description)}"><title>${esc(description)}</title>${known?`<rect x="${px}" y="${y(value)}" width="${step*.68}" height="${Math.max(2,230-y(value))}" fill="${r.complete?"var(--mnd-actual)":"#ec941b"}" rx="2"/>`:`<text x="${px+step*.34}" y="218" text-anchor="middle">—</text>`}</g><text x="${px+step*.34}" y="260" text-anchor="middle">${label}</text>`;
    }).join("");
    return `<section class="billing-chart"><h2>Měsíční odběr podle měření HA</h2><p class="axis-unit">m³</p><svg class="billing-plot" viewBox="0 0 600 280" role="img" aria-label="Měsíční odběr podle měření HA">${axes}${bars}</svg><div class="chart-legend"><span><i style="background:var(--mnd-actual)"></i>Úplný měsíc</span><span><i style="background:#ec941b"></i>Neúplný měsíc</span><span>— <span>Údaje chybí</span></span></div><p class="muted">Oranžové sloupce obsahují pouze známou část měsíce. Chybějící data nejsou nulová spotřeba. Celkový odběr pro vyúčtování přebírá MND; jeho souhrn nemusí odpovídat součtu sloupců HA.</p></section>`;
  }
  liveMetrics(settings=this._detail?.place.settings||{}){
    /* Živé stavy jsou nezávislé na třicetisekundovém účetním dotazu. Stáří
     * počítáme z reportu/aktualizace, nikdy z last_changed. Nula je platné
     * měření; chyba a nekompatibilní jednotka zůstávají nedostupností. */
    const states=this._hass?.states||{},r=this._detail?.result||{};
    const read=(entity,units,maxAge,mirror)=>{
      const state=states[entity],at=state?.last_reported||state?.last_updated;
      if(!state||state.state==null||String(state.state).trim()===""||["unknown","unavailable"].includes(state.state))return {value:null,quality:"unavailable",at};
      if(!Object.hasOwn(units,state.attributes?.unit_of_measurement))return {value:null,quality:"incompatible_unit",at};
      const value=Number(state.state);
      // Frontend nemusí dostávat bezezměnové reporty. Serverový last_reported
      // lze použít jen pro tutéž hodnotu; výpadek ani nové měření nezakrývá.
      const reported=mirror?.quality==="current"&&Number(mirror.value)===value*units[state.attributes.unit_of_measurement]&&Date.parse(mirror.reported_at)>Date.parse(at)?mirror.reported_at:at;
      const age=(Date.now()-Date.parse(reported))/1000;
      if(!Number.isFinite(value)||value<0||!Number.isFinite(age))return {value:null,quality:"unavailable",at};
      if(age<0||age>maxAge)return {value:null,quality:"stale",at:reported};
      return {value:value*units[state.attributes.unit_of_measurement],quality:"current",at:reported};
    };
    const flowEntity=settings.flow_entity||this._config?.entities?.current_flow_m3h;
    const flow=flowEntity?read(flowEntity,{"m³/h":1,"m3/h":1,"L/min":.06,"l/min":.06,"L/h":.001,"l/h":.001,"m³/s":3600,"m3/s":3600},settings.flow_max_age??900,{value:r.current_flow_m3h,quality:r.flow_status,reported_at:r.flow_at}):{value:r.current_flow_m3h??null,quality:r.flow_status||"unavailable",at:r.flow_at};
    // Bez připojeného hass zdroje ověříme i stáří odpovědi serveru.
    if(!flowEntity&&flow.at&&(Date.now()-Date.parse(flow.at))/1000>(settings.flow_max_age??900)){flow.value=null;flow.quality="stale";}
    const power=read(settings.boiler_power_entity,{W:1,kW:1000},settings.boiler_max_age??900,r.boiler?.power);
    const energy=read(settings.boiler_energy_entity,{Wh:.001,kWh:1},settings.boiler_max_age??900,r.boiler?.energy);
    const demand=states[settings.boiler_demand_entity];
    const action=demand?.attributes?.hvac_action;
    const requested=!demand||["unavailable","unknown"].includes(demand.state)?null:action==="heating"||demand.state==="on"?true:["idle","off"].includes(action)||demand.state==="off"?false:null;
    return {flow,power,energy,requested};
  }
  qualityText(quality){return this.text(({current:"aktuální",stale:"zastaralý report",incompatible_unit:"nepodporovaná jednotka"})[quality]||"nedostupný");}
  updateLiveMetrics(){
    if(!this.shadowRoot||!this._detail)return;
    const settings=this._detail.place.settings||{},m=this.liveMetrics(settings);
    const values={flow:this.number(m.flow.value,"m³/h"),flow_status:this.qualityText(m.flow.quality),flow_at:this.dateText(m.flow.at,true),
      boiler_power:this.number(m.power.value,"W"),boiler_energy:this.number(m.energy.value,"kWh"),
      boiler_status:this.qualityText(m.power.quality),boiler_at:this.dateText(m.power.at,true),
      gas_at:this.dateText(this._detail.result.consumption?.month?.observed_to,true),boiler_demand:this.text(m.requested===true?"Požadavek topení zapnutý":m.requested===false?"Požadavek topení vypnutý":"Požadavek topení nedostupný")};
    values.gas_today=this.number(this._detail.result.consumption?.today?.value_m3,"m³");
    values.gas_month=this.number(this._detail.result.consumption?.month?.value_m3,"m³");
    this.shadowRoot.querySelectorAll("[data-live]").forEach(node=>{if(Object.hasOwn(values,node.dataset.live))node.textContent=values[node.dataset.live];});
    // Průběžný detail se může změnit i při zaměřeném jiném ovladači.
    // Nahrazujeme pouze vlastní neinteraktivní obsah, nikdy aktivní proklik.
    this.shadowRoot.querySelectorAll("[data-own-billing]").forEach(node=>{
      if(node.contains(this.shadowRoot.activeElement))return;
      const markup=this.ownBillingContent(node.dataset.ownBilling==="compact");
      if(node._mndOwnMarkup!==markup){node.innerHTML=markup;node._mndOwnMarkup=markup;}
    });
    if(this._historyCard)this._historyCard.hass=this._hass;
    const form=this.shadowRoot.querySelector('form[data-section="boiler"]');
    const preview=form?.querySelector("[data-boiler-preview]");
    if(preview){
      const selected=Object.fromEntries(["power","energy","demand"].map(k=>[`boiler_${k}_entity`,form.elements.namedItem(`boiler_${k}_entity`).value]));
      const live=this.liveMetrics({...settings,...selected});
      preview.textContent=`${this.text("Náhled vybraných zdrojů")}: ${this.number(live.power.value,"W")} · ${this.qualityText(live.power.quality)} · ${this.number(live.energy.value,"kWh")}`;
    }
  }
  metric(label,value,unit,{entity,live}={}){
    const content=`<span ${live?`data-live="${live}"`:""}>${this.number(value,unit)}</span>`;
    return `<div class="card"><div class="label">${this.text(label)}</div>${entity?`<button class="value metric" data-entity="${esc(entity)}" aria-label="${esc(this.text(label))}">${content}</button>`:`<div class="value">${content}</div>`}</div>`;
  }
  detailLink(tab,label){
    const nav=this._config?.navigation?.find(n=>n.tab===tab);
    return nav?`<a href="${esc(nav.path)}">${this.text(label)}</a>`:`<button data-tab="${tab}">${this.text(label)}</button>`;
  }
  weeklyChart(){
    const rows=this._detail?.result.consumption?.days||[];
    if(!rows.length||rows.every(r=>r.value_m3==null))return `<p class="muted">${this.text("Pro sedmidenní graf zatím chybí měření HA.")}</p>`;
    const maximum=Math.max(1,...rows.map(r=>Number(r.value_m3)||0))*1.1;
    const width=480/rows.length;
    return `<section class="billing-chart weekly-consumption"><h2>${this.text("Plyn za posledních sedm dní")}</h2><svg class="billing-plot" viewBox="0 0 600 240" role="img" aria-label="${this.text("Plyn za posledních sedm dní")}"><text x="25" y="22">m³</text>${rows.map((r,i)=>{
      const x=75+i*width,known=r.value_m3!=null,height=known?Number(r.value_m3)/maximum*160:0;
      const label=`${this.dateText(r.date)} · ${this.number(r.value_m3,"m³")} · ${this.text(r.complete?"úplný den":"neúplný den")}`;
      return `<g role="img" tabindex="0" aria-label="${esc(label)}"><title>${esc(label)}</title>${known?`<rect x="${x}" y="${185-height}" width="${width*.7}" height="${Math.max(2,height)}" rx="3" fill="${r.complete?"var(--mnd-actual)":"#ec941b"}"/>`:`<text x="${x}" y="180">—</text>`}<text x="${x}" y="214">${esc(String(r.date).slice(8))}</text></g>`;
    }).join("")}</svg><p class="muted">${this.text("Oranžová ukazuje pouze známou část dne. Mezery nejsou nulová spotřeba.")}</p></section>`;
  }
  ownBillingContent(compact=false){
    /* Výsledek se vykreslí jen z odděleného vlastního kontraktu. Neúplný
     * výpočet uvádí konkrétní příčinu a proklik, nikdy hodnotu od dodavatele
     * pod názvem vlastního odhadu. Odkazy nic neukládají. */
    const own=this._detail?.result?.own_billing||{},reason=own.reason;
    const messages={
      period_start_reading_unverified:"Chybí přesně časovaný odečet plynoměru na začátku účetního období.",
      representative_year_missing:"Chybí souvislá roční historie skutečného měření pro sezónní odhad.",
      sample_history_start_missing:"Chybí návazné vzorky zdroje od začátku období.",
      history_source_unverified:"Propojení historického a aktuálního zdroje měření není doloženo.",
      history_unit_changed:"Historický zdroj změnil jednotku nebo ji neuvádí; návaznost je třeba ověřit.",
      history_sources_disagree:"Historie HA se rozchází s fyzickými odečty MND; zkontrolujte podklady měření.",
      conversion_period_missing_or_ambiguous:"Chybí jednoznačný převod m³ na energii pro celé období.",
      anchor_time_unpaired:"Chybí platná návaznost měření na plynoměr nebo aktuální údaj.",
      calibration_required:"Chybí platná návaznost měření na plynoměr nebo aktuální údaj.",
      sensor_gap:"Chybí platná návaznost měření na plynoměr nebo aktuální údaj.",
      sensor_reset:"Chybí platná návaznost měření na plynoměr nebo aktuální údaj.",
      measurement_not_current_day:"Chybí platná návaznost měření na plynoměr nebo aktuální údaj.",
      meter_changed:"Doložené odečty se rozcházejí nebo byl změněn plynoměr.",
      meter_decrease:"Doložené odečty se rozcházejí nebo byl změněn plynoměr.",
      reading_time_ambiguous:"Doložené odečty se rozcházejí nebo byl změněn plynoměr.",
      overdue_advance:"Úhrady nebo budoucí předpisy záloh nejsou dostatečně doložené.",
      advances_missing:"Úhrady nebo budoucí předpisy záloh nejsou dostatečně doložené.",
      advance_due_missing:"Úhrady nebo budoucí předpisy záloh nejsou dostatečně doložené.",
      advance_details_incomplete:"Úhrady nebo budoucí předpisy záloh nejsou dostatečně doložené.",
      credit_or_refund_unresolved:"Úhrady nebo budoucí předpisy záloh nejsou dostatečně doložené."
    };
    const paymentReasons=["overdue_advance","advances_missing","advance_due_missing","advance_details_incomplete","credit_or_refund_unresolved","price_or_payment_incomplete"];
    const target=paymentReasons.includes(reason)?this.editorUrl("","","accounting")+"#mnd-advances":
      ["period_start_reading_unverified","meter_changed","meter_decrease","reading_time_ambiguous"].includes(reason)?this.editorUrl("readings"):
      ["representative_year_missing","sample_history_start_missing"].includes(reason)?this.editorUrl("","","history"):
      reason==="conversion_period_missing_or_ambiguous"?this.editorUrl("conversions"):
      ["history_source_unverified","history_unit_changed","history_sources_disagree"].includes(reason)?this.editorUrl("settings","history_source_entity"):
      this.editorUrl("settings","source_entity");
    if(own.status!=="estimated"||own.balance_czk==null){
      const coverage=own.profile_complete_days==null?"":`<p class="muted">${this.text("Pokrytí roční historie")}: ${esc(own.profile_complete_days)} / ${esc(own.profile_required_days)} ${this.text("dní")}${!compact&&own.profile_missing_months?.length?`<br>${this.text("Chybějící měsíce nebo jejich části")}: ${esc(own.profile_missing_months.join(", "))}`:""}</p>`;
      return `<h3>${this.text("Náš výpočet podle odečtů a měření HA")}</h3><p>${this.text("Vlastní odhad zatím není dostupný.")}</p><p class="muted">${this.text(messages[reason]||"Ověřte dostupnost období, cen a plateb.")}</p>${coverage}<p><a href="${esc(target)}">${this.text("Zkontrolovat podklady")}</a></p>`;
    }
    const label=Number(own.balance_czk)>=0?"Očekávaný přeplatek":"Očekávaný nedoplatek";
    const values=[[own.boundary_estimated?"Spotřeba dosud (orientačně)":"Spotřeba podle měření dosud",own.actual_mwh,"MWh"],["Odhad odběru celkem podle měření",own.total_mwh,"MWh"],["Orientační náklady dosud",own.known_cost_czk,"Kč"],["Odhad nákladů podle měření",own.forecast_cost_czk,"Kč"],["Uhrazené zálohy",own.paid_czk,"Kč"],["Zálohy zahrnuté do výhledu",own.remaining_payments_czk,"Kč"],["Očekávané platby celkem",own.expected_payments_czk,"Kč"]];
    const approximate=own.boundary_estimated?`<p class="muted">${this.text("Orientační odhad z odečtů MND a měření HA")}</p>`:"";
    const liveWarning=own.live_status&&!["current","awaiting_new_sample"].includes(own.live_status)?
      `<p class="muted">${this.text("Přírůstek po daném čase nebyl ověřen. Zbývající čas je v odhadu.")}</p>`:"";
    const pending=own.new_reading_pending?`<p class="notice">${this.text(own.new_reading_pending==="reading_value_conflict"?"Zadaný stav nesouhlasí s odečtem MND":"Nový odečet čeká na ověřený čas")}. <a href="${esc(this.editorUrl("readings"))}">${this.text("Doplnit přesný čas fyzického odečtu")}</a></p>`:"";
    const anchor=own.mnd_anchor_to?`<p class="muted">${this.text("Použitý odečet MND")} · ${this.dateText(own.mnd_anchor_at||own.mnd_anchor_to, Boolean(own.mnd_anchor_at))}</p>`:"";
    const calculated=!compact&&own.calculated_at?`<p class="muted">${this.text("Přepočteno")} · ${this.dateText(own.calculated_at,true)}</p>`:"";
    // Předpokládaná záloha není dokladem o předpisu ani skutečné úhradě.
    // Rozpor mezi zdroji se zobrazuje i v přehledu, nikoli až v administraci.
    const assumed=own.assumed_advances||[],conflicts=own.history_conflicts||[];
    const assumptions=assumed.length?`<p class="muted">${this.text("Výhled zahrnuje předpokládanou zálohu, která dosud není v podkladech MND.")}${compact?"":` ${assumed.map(row=>`${this.dateText(row.date)}: ${this.number(row.amount,"Kč")}`).join("; ")}`}</p>`:"";
    const conflictWarning=conflicts.length?`<p class="muted">${this.text("Historie HA se rozchází s odečty MND. Pro dotčené intervaly se používá orientační rozdělení odečtů MND.")}${compact?"":` ${conflicts.map(row=>`${this.dateText(row.from)}–${this.dateText(row.to)}: MND ${this.number(row.mnd_m3,"m³")}, HA ${this.number(row.ha_min_m3,"m³")}–${this.number(row.ha_max_m3,"m³")}`).join("; ")}`}</p>`:"";
    const detail=compact?"":`<table><tbody>${values.map(([name,value,unit])=>`<tr><td>${this.text(name)}</td><td>${this.number(value,unit)}</td></tr>`).join("")}</tbody></table><p class="muted">${this.text("Odhad zahrnuje sezónní profil a orientační zbývající část dne.")}</p>${own.boundary_estimated?`<p class="muted">${this.text("Denní odečty MND jsou časově přibližné. Starší spotřeba mezi odečty je rozdělena rovnoměrně; chybějící hodiny nejsou nulová spotřeba.")}</p><p class="muted">${this.text("Dnů historického profilu doplněných odhadem z MND")}: ${esc(own.interpolated_days??0)}</p>`:""}${own.history_source_assumed?`<p class="muted">${this.text("Vazba zdrojů HA je předpokládaná; ověřte ji v nastavení.")} <a href="${esc(this.editorUrl("settings","history_link_confirmed"))}">${this.text("Potvrdit vazbu zdrojů")}</a></p>`:""}<p class="muted">${this.text("Stálá platba za dnešek není zahrnuta do dosavadních nákladů; celkový výhled ji obsahuje.")}</p>${own.conversion_estimated?`<p class="muted">${this.text("Použitý převod m³ na energii je orientační.")}</p>`:""}${own.warnings?.includes("tariff_energy_prorated")?`<p class="muted">${this._hass?.language?.startsWith("en")?"Energy without a daily breakdown is estimated by days per tariff.":"Spotřebu bez denního rozpisu rozdělujeme mezi ceníky odhadem podle počtu dní."}</p>`:""}${own.warnings?.includes("future_regulated_price_assumed")?`<p class="muted">${this.text("Budoucí regulované ceny používají poslední známé sazby.")}</p>`:""}`;
    return `<h3>${this.text("Náš výpočet podle odečtů a měření HA")}</h3>${approximate}<p>${this.text(label)}</p><p class="balance-value">${this.number(String(own.balance_czk).replace(/^-/ ,""),"Kč")}</p><p class="muted">${this.text(own.measured_basis==="physical_anchor"?"Fyzický odečet v":"Výpočet zahrnuje měření do")} ${this.dateText(own.measured_at,true)}</p>${anchor}${pending}${calculated}${liveWarning}${assumptions}${conflictWarning}${detail}`;
  }
  overview(){
    const r=this._detail?.result||{},b=r.billing||{},s=this._detail?.place.settings||{},c=r.consumption||{};
    const m=this.liveMetrics(),balance=b.forecast_balance_czk;
    const cloudWarning=r.cloud_status==="reauth_required"?"Přihlaste se znovu k MND. Zobrazeny jsou poslední dostupné podklady.":
      r.cloud_status&&!["connected","not_connected"].includes(r.cloud_status)?"Načtení některých podkladů MND se nezdařilo.":null;
    const title=b.confirmed_invoice?"Výsledek originálního vyúčtování":balance==null?"Odhad vyúčtování čeká na podklady":Number(balance)>=0?"Očekávaný přeplatek":"Očekávaný nedoplatek";
    return `<div class="overview-grid"><section><h2>${this.text("Právě teď")}</h2><div class="grid">${this.metric("Aktuální průtok",m.flow.value,"m³/h",{entity:s.flow_entity||this._config?.entities?.current_flow_m3h,live:"flow"})}${s.boiler_enabled?this.metric("Elektrický příkon kotle",m.power.value,"W",{entity:s.boiler_power_entity,live:"boiler_power"}):""}</div><p class="muted"><span data-live="flow_status">${this.qualityText(m.flow.quality)}</span> · <span data-live="flow_at">${this.dateText(m.flow.at,true)}</span>${s.boiler_enabled?`<br>${this.text("Kotel")}: <span data-live="boiler_status"></span> · <span data-live="boiler_at"></span>`:""}</p></section>
      <section><h2>${this.text("Spotřeba")}</h2><div class="grid">${this.metric("Plyn dnes",c.today?.value_m3,"m³",{live:"gas_today"})}${this.metric("Plyn tento měsíc",c.month?.value_m3,"m³",{live:"gas_month"})}</div><p class="muted">${this.text("Známá část měření HA; data do")}: <span data-live="gas_at">${this.dateText(c.month?.observed_to,true)}</span></p>${this.detailLink("readings","Podrobnosti spotřeby")}</section>
      <section><h2>${this.text("Vyúčtování")}</h2>${cloudWarning?`<p class="notice">${this.text(cloudWarning)}</p>`:""}${b.confirmed_invoice?"":`<div data-own-billing="compact">${this.ownBillingContent(true)}</div>`}${b.confirmed_invoice?"":`<p class="muted">${this.text("Náš výpočet z prognózy spotřeby MND")}${b.snapshot_at?` · ${this.text("Podklady MND načteny")}: ${this.dateText(b.snapshot_at,true)}`:""}</p>`}<h3>${this.text(title)}</h3><p class="balance-value">${this.number(balance==null?null:String(balance).replace(/^-/ ,""),"Kč")}</p><p>${this.text("Účetní období MND")}: ${this.dateText(b.from)} → ${this.dateText(b.to)}</p><p class="muted">${this.text("Odečet MND")}: ${this.dateText(b.actual_through||r.latest_mnd_date)}</p>${b.forecast_mwh&&!b.confirmed_invoice?`<p class="muted">${this.text("Odhad spotřeby celkem")} · ${this.number(b.forecast_mwh,"MWh")}</p>`:""}${this.detailLink("accounting","Podrobnosti účetnictví")}<details><summary>${this.text("Proč se výsledky liší?")}</summary><p>${this.text("Vlastní odhad vychází z odečtů a měření HA, výhled MND z prognózy dodavatele. Podrobnosti a předpoklady najdete v účetnictví. Elektřina kotle se nezapočítává.")}</p></details></section></div>${this.weeklyChart()}`;
  }
  readingComparison(){
    const v=this._detail?.result?.reading_increment_comparison;
    if(!v)return "";
    const range=(lower,upper,unit)=>lower==null?"—":upper==null?`≥ ${this.number(lower,unit)}`:
      `${this.number(lower,unit)} – ${this.number(upper,unit)}`;
    return `<section><h2>${this.text("Srovnání mezi fyzickými odečty")}</h2><p>${this.dateText(v.from_at||v.from,Boolean(v.from_at))} → ${this.dateText(v.to_at||v.to,Boolean(v.to_at))}</p><p>${this.text("Fyzický přírůstek")} · ${this.number(v.physical_m3,"m³")}</p><p>${this.text("Měření HA")} · ${range(v.ha_min_m3,v.ha_max_m3,"m³")}</p><p>${this.text("HA minus fyzický přírůstek")} · ${range(v.difference_min_m3,v.difference_max_m3,"m³")}${v.difference_min_percent!=null?` (${range(v.difference_min_percent,v.difference_max_percent,"%")})`:""}</p><p class="muted">${this.text(v.quality==="bounded"?"Rozpětí obsahuje nejistotu hraničních dnů.":"Časové hranice nebo pokrytí měření nejsou úplné.")}</p></section>`;
  }
  dailyTrend(){
    // Částky spočítal server jako Decimal. Čísla JS slouží jen pro souřadnice.
    // Přerušené dny nespojujeme a nulový výsledek má vlastní bod.
    const r=this._detail?.result||{}, {days=[],changes={}}=r.trend||{};
    const en=this._hass?.language?.startsWith("en"), t=(cs,eng)=>en?eng:cs;
    const series=[["own","var(--primary-color)",t("Vlastní","Local")],["mnd","#d97706","MND"]];
    const values=days.flatMap(row=>series.map(([key])=>row[key])).filter(v=>v!=null).map(Number);
    const low=Math.min(0,...values), high=Math.max(0,...values);
    const x=row=>16+568*(Date.parse(row.date)-Date.parse(days[0].date))/Math.max(86400000,Date.parse(days.at(-1).date)-Date.parse(days[0].date));
    const y=v=>154-140*(Number(v)-low)/(high-low||1);
    const plot=series.map(([key,color,label])=>days.map((row,i)=>{
      if(row[key]==null)return "";
      const prev=days[i-1], join=prev?.[key]!=null&&Date.parse(row.date)-Date.parse(prev.date)===86400000;
      return `<g fill="${color}">${join?`<line stroke="${color}" stroke-width="2" x1="${x(prev)}" y1="${y(prev[key])}" x2="${x(row)}" y2="${y(row[key])}"/>`:""}<circle cx="${x(row)}" cy="${y(row[key])}" r="3"><title>${esc(row.date)} · ${label} · ${this.number(row[key],"Kč")}</title></circle></g>`;
    }).join("")).join("");
    const delta=(key,label)=>changes[key]==null?"":`<p>${label} · ${Number(changes[key])>0?"+":""}${this.number(changes[key],"Kč")}</p>`;
    const last=days.at(-1), before=days.at(-2);
    const quality=r.meter_check_summary;
    return `<section class="daily-trend"><h2>${t("Vývoj vyúčtování","Balance trend")}</h2>
      <p>${t("První výhled každého dne a aktuální výpočet. Kladné saldo je přeplatek.","First estimate each day and current calculation. Positive means credit.")}</p>
      ${last?series.map(([key,color,label])=>`<strong style="color:${color}">● ${label}</strong> ${this.number(last[key],"Kč")}`).join(" · "):""}
      ${days.length>1?`<svg viewBox="0 0 600 180" width="100%" role="img" aria-label="${t("Saldo v Kč","Balance in CZK")}"><path stroke="currentColor" opacity=".35" d="M16 ${y(0)}H584"/>${plot}</svg><p>${esc(days[0].date)} — ${esc(last.date)} · ${this.number(low,"Kč")} … ${this.number(high,"Kč")}</p>`:""}
      <h3>${t("Od včerejšího prvního výhledu","Since yesterday’s first estimate")}</h3>
      ${changes.own==null&&changes.mnd==null?t("Chybí srovnatelné denní údaje.","No comparable daily data."):""}
      ${delta("own",t("Vlastní saldo","Local balance"))}
      ${changes.own!=null?delta("payments",t("Vliv očekávaných plateb","Expected payments impact"))+delta("cost",t("Vliv nákladů","Cost impact")):""}
      ${delta("mnd",t("Saldo MND","MND balance"))}
      ${changes.own!=null&&before?.reading_date!==last?.reading_date?t("Změnilo se datum posledního odečtu MND.","Latest reading date changed."):""}
      <h3>${t("Kvalita dat","Data quality")}</h3>
      <p>${t("Dny se snímkem včetně dneška","Days with estimates including today")} · ${days.length} · ${t("Poslední odečet MND","Last MND reading")} · ${esc(r.latest_mnd_date||"—")}</p>
      <p>${t("Použité měření HA nebo fyzický odečet","Measurement used")} · ${esc(r.own_billing?.measured_at||"—")}</p>
      <p>${t("Kontrola plynoměru","Meter check")} · ${this.checkLabel(quality)}</p></section>`;
  }
  checkLabel(row){
    // Přesnost párování nevyjadřuje úplnost celé historie.
    const en=this._hass?.language?.startsWith("en");
    if(row?.gap_detected)return en?"Gaps in history":"Mezery v historii";
    if(row?.quality==="paired")return en?"Paired":"Spárováno";
    if(row?.quality==="approximate")return en?"Approximate":"Orientační";
    return en?"Unavailable":"Nedostupné";
  }
  intervalTable(){
    const rows=this._detail?.result?.check_intervals||[];
    if(rows.length<2)return "";
    const en=this._hass?.language?.startsWith("en");
    return `<h3>${en?"HA minus meter by interval":"Rozdíl HA minus plynoměr podle intervalu"}</h3>
      <div class="scroll"><table><tbody>${rows.map(row=>`<tr><td>${esc(row.start)} → ${esc(row.end)}</td><td>${this.number(row.difference_m3,"m³")}</td><td>${this.number(row.difference_percent,"%")}</td><td>${this.checkLabel(row)}</td></tr>`).join("")}</tbody></table></div>`;
  }
  meterCheckDetails(){
    /* Čtecí detail používá jediný serverový výpočet a původní časy záznamů.
     * Chybějící rozdíl zůstává pomlčka. Správa je u konkrétního místa. */
    const points=[...(this._detail?.place?.meter_checks||[])].sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
    const result=this._detail?.result?.meter_check_summary;
    const quality={exact:"Přesný čas",bounded:"Shodný stav před a po odečtu",nearby:"Nejbližší report, orientační"};
    const reasons={meter_check_source_changed:"Body mají jiné měřidlo, zdroj, jednotku nebo převod.",
      meter_check_boundary_overlap:"Časy obou reportů nelze chronologicky oddělit.",
      meter_check_physical_decrease:"Fyzický stav na druhém bodě je nižší.",
      meter_check_reset:"Čítač mezi body klesl nebo byl resetován. Rozdíl nelze spolehlivě určit."};
    const headers=["Čas fyzického odečtu","Fyzický stav","Čas reportu HA","Stav čítače HA","Časové spárování"];
    const rows=points.slice(0,10).map(p=>`<tr><td>${this.dateText(p.at,true,true)}</td><td>${this.number(p.physical,"m³")}</td><td>${this.dateText(p.report_at,true,true)}${p.confirmed_to?` → ${this.dateText(p.confirmed_to,true,true)}`:""}</td><td>${this.number(p.counter,p.unit==="pulse"?this.text("Pulsy"):"m³")}</td><td>${this.text(quality[p.quality]||"—")}</td></tr>`).join("");
    const coverage=result?.gap_detected?`<p>${this.text("Úplné vnitřní dny bez doloženého pokrytí")} · ${esc(result.full_days_missing)}</p>`:"";
    const comparison=!result?`<p>${this.text("Uložte dva kontrolní body stejného plynoměru.")}</p>`:result.reason?
      `<p class="notice">${this.text(reasons[result.reason]||"Historii čítače se nepodařilo vyhodnotit.")}</p>`:
      `<p>${this.text("Přírůstek plynoměru")} · ${this.number(result.physical_m3,"m³")}</p>
       <p>${this.text("Přírůstek čítače HA")} · ${this.number(result.ha_m3,"m³")}</p>
       <p><strong>${this.text("Rozdíl HA minus plynoměr")} · ${this.number(result.difference_m3,"m³")}</strong>${result.difference_percent!=null?` (${this.number(result.difference_percent,"%")})`:""}</p>
       ${coverage}<p class="muted">${this.text(result.quality==="approximate"?"Výsledek je orientační. Časy reportů se liší nebo historie obsahuje mezery či známky výpadku.":"Přírůstky vycházejí ze spárovaných stavů. Dostupná historie může zachytit jen zaznamenané výpadky a resety.")}</p>`;
    return `<section class="meter-check"><h2>${this.text("Kontrola plynoměru a čítače HA")}</h2>${comparison}${this.intervalTable()}${rows?`<div class="scroll"><table><thead><tr>${headers.map(h=>`<th>${this.text(h)}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div>`:""}<p><a href="${esc(this.editorUrl("meter_check"))}">${this.text("Otevřít kontrolu v konfiguraci místa")}</a></p></section>`;
  }
  boilerDetails(){
    const s=this._detail?.place.settings||{},b=this._detail?.result.boiler||{},e=b.electricity||{};
    const graph=`<section><h2>${this.text(s.boiler_enabled?"Průtok a provoz kotle – 24 hodin":"Průtok plynu – 24 hodin")}</h2><div id="boiler-history"></div>${s.boiler_enabled?`<p class="muted">${this.text("Požadavek termostatu není samostatným důkazem hoření. Rozdílné jednotky mají samostatné grafy se stejnou časovou osou.")}</p>`:""}</section>`;
    if(!s.boiler_enabled)return s.flow_entity?graph:"";
    const partial=row=>`${this.text("Známá část; data do")}: ${row?.observed_to?this.dateText(new Date(row.observed_to*1000).toISOString(),true):"—"} · ${row?.known_hours??"—"}/${row?.expected_closed_hours??"—"} h`;
    return `<section><h2>${this.text("Elektrická spotřeba kotle")}</h2><div class="grid">${this.metric("Elektrický příkon kotle",null,"W",{entity:s.boiler_power_entity,live:"boiler_power"})}${s.boiler_energy_entity?this.metric("Celkový stav elektroměru kotle",null,"kWh",{entity:s.boiler_energy_entity,live:"boiler_energy"}):""}</div><p class="muted"><span data-live="boiler_status"></span> · <span data-live="boiler_at"></span></p>${s.boiler_demand_entity?'<p data-live="boiler_demand"></p>':""}${s.boiler_energy_entity?`<div class="grid">${this.metric("Elektřina dnes",e.today?.value_kwh,"kWh")}${this.metric("Elektřina tento měsíc",e.month?.value_kwh,"kWh")}</div><p class="muted">${this.text("Dnes")}: ${partial(e.today)}<br>${this.text("Tento měsíc")}: ${partial(e.month)}</p>`:""}<p class="muted">${this.text("Zásuvka měří celý připojený kotel včetně elektroniky a čerpadla. Elektřina je oddělená od plynu a vyúčtování MND.")}</p></section>${graph}`;
  }
  balanceHistory(){
    // Graf čte uložené stavy výsledku, nikoli zpětně dopočítané odhady.
    // Kladné Kč jsou přeplatek, záporné Kč nedoplatek; mezery nejsou nula.
    const entity=this._detail?.entities?.own_forecast_balance_czk;
    return `<section><h2>Vývoj vlastního odhadu</h2><p class="muted">Kladná hodnota znamená přeplatek, záporná nedoplatek. Graf ukazuje uloženou historii za posledních 7 dní. Starší odhady nelze zpětně doplnit; dostupnost historie závisí na nastavení Home Assistantu.</p>${entity?`<div id="balance-history"></div><p><a href="/history?entity_id=${encodeURIComponent(entity)}">Otevřít podrobnou historii</a></p>`:`<p>Historie zatím není dostupná: senzor vlastního odhadu nebyl nalezen.</p>`}</section>`;
  }
  async mountHistory(){
    /* Nativní čtecí karta zajišťuje Recorder graf i obsluhu změn hass.
     * Opožděné načtení pomocníka nesmí vložit graf do jiné podstránky. */
    const host=this.shadowRoot.getElementById("boiler-history")||this.shadowRoot.getElementById("balance-history");
    // Jediný mount pro konkrétní host zabrání duplicitním kartám při
    // souběžném načtení pomocníka; nový render dostane nový host.
    if(host&&this._historyMountHost===host)return;
    this._historyMountHost=host;this._historyCard=null;
    if(!host)return;
    const s=this._detail?.place.settings||{};
    const balance=host.id==="balance-history";
    const entities=(balance?[this._detail?.entities?.own_forecast_balance_czk]:[s.flow_entity,...(s.boiler_enabled?[s.boiler_power_entity,s.boiler_demand_entity]:[])]).filter(Boolean);
    if(!entities.length)return;
    if(typeof globalThis.loadCardHelpers!=="function"){
      const link=document.createElement("a");link.href=`/history?entity_id=${encodeURIComponent(entities.join(","))}`;link.textContent=this.text("Otevřít historii v Home Assistantu");host.append(link);return;
    }
    try{
      const helpers=await globalThis.loadCardHelpers();
      if(!host.isConnected||this._historyMountHost!==host||this.shadowRoot.getElementById(host.id)!==host){if(this._historyMountHost===host)this._historyMountHost=null;return;}
      const card=helpers.createCardElement({type:"history-graph",hours_to_show:balance?168:24,entities});card.hass=this._hass;host.append(card);this._historyCard=card;
    }catch{host.textContent=this.text("Graf historie není dostupný.");}
  }
  financeMarkup(){
    const evidence=this._detail?.place.portal_evidence||{};
    const advances=evidence.advances;
    const invoices=evidence.invoices;
    const section=(data,kind,title)=>`<section id="mnd-${kind}"><h2>${title}</h2>${data?`<p class="muted">Aktualizováno: ${esc(data.acquired_at)} · ${data.list_complete&&data.details_complete&&data.details_refreshed_all!==false?"Seznam a detaily načteny":"Částečné podklady"}</p>${table(data.rows||[],kind==="advances"?[["due","Splatnost"],["prescribed","Předpis Kč"],["paid","Uhrazeno Kč"],["remaining","Zbývá Kč"],["state","Stav"]]:[["number","Doklad"],["from","Od"],["to_inclusive","Do včetně"],["invoice_result","Výsledek dle MND Kč"],["remaining","Zbývá dle MND Kč"],["state","Stav"]])}${(data.rows||[]).map(row=>`<button data-finance-kind="${kind}" data-finance-id="${esc(row.id)}">Detail ${esc(row.number)}</button>`).join(" ")}${this._admin?`<p><button data-finance-export="${kind}">Export ${kind==="advances"?"historie záloh":"přehledu vyúčtování"}</button></p>`:""}`:`<p>${evidence.errors?.[kind]?"Načtení MND selhalo. Poslední dostupné údaje zůstávají zachovány.":"Dosud nenačteno z MND."}</p>`}</section>`;
    const selected=this._financeDetail;
    return section(advances,"advances","Historie záloh MND")+(this._admin?`<section><h3>Přiřazení do místní evidence</h3><p>Potvrzením přiřadíte předpisy splatné ve zvoleném účetním období a jejich skutečné úhrady do tohoto období. Ruční duplicitní platby nejprve zkontrolujte. Úplnost historie se nepotvrzuje automaticky.</p><label><input id="confirm-finance" type="checkbox"> Potvrzuji přiřazení a kontrolu ručních duplicit</label><button id="accept-advances">Převzít předpisy a úhrady do období</button></section>`:"")+section(invoices,"invoices","Vyúčtování MND")+(selected?`<section><h2>Detail ${esc(selected.number)}</h2><p>${esc(selected.from||"")} → ${esc(selected.to_inclusive||"")} · ${esc(selected.state||"")}</p><p>Předpis Kč: ${this.number(selected.prescribed)} · Uhrazeno Kč: ${this.number(selected.paid)} · Zbývá dle MND Kč: ${this.number(selected.remaining)}</p><h3>Skutečně zaúčtované úhrady dokladu</h3>${selected.payments_known?table(selected.payments,[["date","Datum úhrady"],["amount","Kč"]]):"Detail úhrad dosud nebyl načten."}${selected.kind==="invoices"?`<button id="invoice-pdf">Stáhnout vyúčtování PDF</button>`:""}<p class="muted">Úhrady jsou přiřazené k tomuto dokladu; předpis není skutečná platba. Výsledek a stav vypořádání jsou údaje dodavatele.</p></section>`:"");
  }
  chart(){const snapshots=this._detail?.place.snapshots || [];const selected=snapshots[this._snapshotIndex ?? snapshots.length-1];const rows=selected?.periods || [];
    if(!rows.length)return '<section><h2>Spotřeba a prognózy MND</h2><div class="no-data">Dosud nebyl importován snapshot prognózy.</div></section>';
    const values=rows.map(p=>[p.ReadingsMwh,p.PastEstimateMwh,p.FutureEstimateMwh].map(v=>v===null||v===undefined?null:Number(v)));
    const maximum=Math.max(1,...values.map(v=>v.reduce((s,x)=>s+(x||0),0)));
    return `<section><h2>Uložený výhled MND</h2><p class="muted">Snapshot: ${esc(selected.retrieved_at)} · MWh. Neznámé díly nejsou nuly.</p><svg viewBox="0 0 700 250" role="img" aria-label="Spotřeba podle odečtů, odhad minulosti a odhad budoucnosti"><line x1="20" y1="210" x2="680" y2="210" stroke="currentColor" opacity=".3"/>${values.map((v,i)=>{let y=210;const width=600/Math.max(1,values.length);return v.map((value,j)=>{if(value===null)return "";const h=value/maximum*170;y-=h;return `<rect x="${30+i*width}" y="${y}" width="${Math.min(width-15,95)}" height="${h}" fill="${["var(--mnd-actual)","var(--mnd-estimate)","none"][j]}" stroke="${j===2?"var(--mnd-actual)":"none"}" ${j===2?'stroke-dasharray="4 3"':""}><title>${esc(TABS.forecasts)}: ${esc(rows[i].From)} až ${esc(rows[i].To)}; ${["odečty","odhad minulosti","odhad budoucnosti"][j]} ${value} MWh</title></rect>`;}).join("")+`<text x="${30+i*width}" y="232" fill="currentColor" font-size="11">${esc(rows[i].From || "?")}</text>`;}).join("")}</svg><div class="legend"><span><i class="dot"></i>Podle odečtů</span><span><i class="dot estimated"></i>Odhad minulosti</span><span><i class="dot future"></i>Odhad budoucnosti</span></div></section>`;
  }
  advancesMarkup(){
    const p=this._detail?.place;const settings=p?.settings || {};
    if(!settings.period_from||!settings.period_to)return "";
    const replaced=new Set(p.events.map(e=>e.supersedes).filter(Boolean));
    const active=p.events.filter(e=>!replaced.has(e.id)&&e.source==="monthly_grid");
    let month=settings.period_from.slice(0,7);const rows=[];
    while(month+"-01"<settings.period_to && rows.length<120){
      const events=active.filter(e=>e.month===month);const plan=events.find(e=>e.role==="prescribed");const paid=events.find(e=>e.role==="payment");
      rows.push(`<tr data-month="${month}"><td>${month}</td><td><input name="prescribed" aria-label="Předpis ${month}" inputmode="decimal" value="${esc(plan?.amount)}"></td><td><input name="paid" aria-label="Úhrada ${month}" inputmode="decimal" value="${esc(paid?.amount)}"></td><td><input name="paid_on" type="date" value="${esc(paid?.date)}"></td></tr>`);
      const [year,m]=month.split("-").map(Number);month=m===12?`${year+1}-01`:`${year}-${String(m+1).padStart(2,"0")}`;
    }
    return `<section><h2>Měsíční zálohy</h2><p class="muted">Prázdné pole zachová údaj. Předpis a skutečná úhrada se ukládají odděleně; vyšší úhrada je povolena.</p><label><input type="checkbox" id="same-plan"> Použít stejný předpis pro měsíce</label><input id="common-plan" inputmode="decimal" aria-label="Společný předpis Kč"><div class="scroll"><table><thead><tr><th>Měsíc</th><th>Předpis Kč</th><th>Uhrazeno Kč</th><th>Datum skutečné úhrady</th></tr></thead><tbody>${rows.join("")}</tbody></table></div><button id="save-advances" class="primary">Uložit celé období</button></section>`;
  }
  extraMarkup(){
    if(!this._detail||!this._admin)return "";
    if(this._tab==="history")return `<section><h2>Připojení a historie</h2><button id="cloud-refresh">Obnovit MND</button> <button id="history-start">Pokračovat v historii MND</button> <button id="history-cancel">Pozastavit úlohu</button><p class="muted"><span>Stav úlohy:</span> ${esc(this._summary?.job?.status || "idle")} · ${esc(this._summary?.job?.reason || "")}</p><h3>Historie senzoru HA</h3><div class="row"><input id="recorder-from" type="date" value="${esc(this._detail.place.settings.period_from)}"><input id="recorder-to" type="date" value="${esc(this._detail.place.settings.period_to)}"></div><button id="recorder-history">Načíst historii senzoru</button></section><section><h2>Záloha a export</h2><label><input id="backup-documents" type="checkbox"> Záloha ZIP včetně dokladů</label><button id="backup">Stáhnout zálohu ZIP</button> <button id="csv">Export odečtů CSV</button></section>`;
    if(this._tab==="forecasts")return `<section><h2>Porovnat uložený výhled s fakturou</h2><p class="muted">Používají se přímo MWh dodavatele; žádný převod m³ se nedopočítává. Potvrďte shodný význam a hranice období.</p><label>Období snapshotu<select id="comparison-period">${(this._detail.place.snapshots[this._snapshotIndex??this._detail.place.snapshots.length-1]?.periods||[]).map((p,i)=>`<option value="${i}">${esc(p.From)} – ${esc(p.To)}</option>`).join("")}</select></label><label>Faktura<select id="comparison-invoice">${this._detail.place.invoices.map(i=>`<option value="${esc(i.id)}">${esc(i.number)} · ${esc(i.from)} – ${esc(i.to)}</option>`).join("")}</select></label><label><input id="confirm-period" type="checkbox"> Potvrzuji shodné hranice a energetickou bázi</label><button id="compare">Porovnat s fakturou</button> <button id="compare-measurement">Porovnat s dokončeným měřením</button>${this._comparison?`<div class="notice">Odchylka výhledu minus skutečnost: ${this.number(this._comparison.difference,"MWh")} · ${this.number(this._comparison.percentage,"%")}</div>`:""}</section><section><h2>Vlastní sezonní odhad</h2><div class="row"><input id="forecast-from" type="date"><input id="forecast-to" type="date"></div><button id="local-forecast">Vypočítat sezonní odhad</button>${this._localForecast?`<p>${this._localForecast.complete?this.number(this._localForecast.value,"m³"):esc(this._localForecast.reason)}</p><p>Odhad zbývajících nákladů: ${this.number(this._localForecast.remaining_cost_czk,"Kč")}</p><p>Odhad výsledku období: ${this.number(this._localForecast.forecast_balance_czk,"Kč")}</p><p>Místní návrh měsíční zálohy: ${this.number(this._localForecast.recommended_advance_czk,"Kč")}</p><p class="muted">${esc((this._localForecast.price_warnings||[]).join(", "))}</p>`:""}</section>`;
    if(this._tab==="accounting"&&this._detail.settlements?.length)return `<section><h2>Vypořádání faktur</h2>${table(this._detail.settlements,[["id","ID faktury"],["result","Původní výsledek Kč"],["remaining","Zbývá uhradit / vrátit Kč"],["over_settled","Vyšší vypořádání Kč"]])}</section>`;
    return "";
  }
  portalMarkup(){
    if(!this._admin||this._tab!=="history"||!this._detail?.place.settings.portal)return "";
    const docs=this._detail.place.portal_evidence?.documents || [];const technical=this._detail.place.technical || {};
    return `<section><h2>Moje MND · smlouva a zákaznické údaje</h2>${table([technical],[["identity","EIC"],["contract","Číslo smlouvy"],["distributor","Distributor"],["meter","Číslo plynoměru"],["measurement","Typ měření"],["annual_mwh","Roční spotřeba MND (MWh)"]])}<p class="muted">Profil a platební přehled se načtou až na vyžádání. Jejich zobrazení nevytváří skutečnou úhradu v účetnictví HA.</p><div class="row"><button id="portal-profile">Zákaznický profil</button><button id="portal-payments">Platební přehled MND</button></div>${this._portalData?`<h3>${esc(this._portalKind)}</h3><pre class="scroll">${esc(JSON.stringify(this._portalData,null,2))}</pre>`:""}<h3>Export odečtů pro interval</h3><p class="muted">Oba dny včetně, nejvýše 366 dní na jeden export. Originál se uloží spolu s odečty.</p><div class="row"><label>Od<input id="export-from" type="date"></label><label>Do včetně<input id="export-to" type="date"></label></div><button id="readings-export">Stáhnout a přijmout odečty MND</button><h3>Smluvní dokumenty</h3>${Array.isArray(docs)?docs.map(d=>`<p><button data-document="${esc(d.DOCID)}">${esc(d.DOC_NAME || d.TYPE || "Dokument")}</button></p>`).join(""):""}<p class="muted">Dokument se ověří proti aktuálnímu seznamu MND a uloží jako soukromý originál.</p><div class="row"><button id="cloud-logout">Odhlásit relaci MND</button><button id="cloud-forget">Odhlásit a zapomenout uložený přístup</button></div><p><a href="/config/integrations/integration/mnd_tariff_accounting">Přihlášení a nastavení integrace v HA</a></p></section>`;
  }
  body(){const p=this._detail?.place;if(!p)return this._failed?"":`<p class="muted">${this._entry&&!this._place?"Odběrné místo není dostupné. Ověřte konfiguraci zařízení.":"Načítání…"}</p>`;
    if(!this._admin){
      if(this._tab==="editor"||this._config?.admin_link)return `<section><h2>Konfigurace odběrného místa</h2><a href="${esc(this._detail.device_url||"/config/devices")}">Otevřít zařízení MND v Nastavení</a></section>`;
      if(this._tab==="history")return this.financeMarkup();
      if(this._tab==="accounting")return this.configurationHelp()+(this._detail?.result?.billing?.confirmed_invoice?"":`<section class="own-billing" data-own-billing="detail">${this.ownBillingContent()}</section>`)+this.balanceHistory()+this.billingSummary()+this.cashChart()+this.financeMarkup();
      if(this._tab==="forecasts")return this.dailyTrend()+this.chart()+`<section><h2>Ověřená porovnání prognóz</h2>${table(p.comparisons||[],[["from","Od"],["to","Do"],["difference","Odchylka MWh"],["percentage","Odchylka %"]])}<p>Porovnání vyžaduje dokončené shodné období a doloženou energetickou bázi. Průběžná spotřeba není chyba celoroční predikce.</p></section>`;
      if(this._tab==="readings")return this.boilerDetails()+this.monthlyChart()+this.meterCheckDetails()+this.readingComparison()+`<section><h2>Historie odečtů</h2>${table(p.readings,[["date","Den"],["value","m³"],["source","Zdroj"],["method","Metoda"]])}</section><section><h2>Porovnání senzoru s odečtem MND</h2>${table(this._detail.result.meter_comparisons||[],[["date","Den"],["expected","Senzor m³"],["actual","MND m³"],["difference","Rozdíl m³"],["percentage","Rozdíl %"],["reason","Stav porovnání"]])}</section>`;
    }
    switch(this._tab){
      case "overview":return this.overview()+this.configurationHelp();
      case "readings":return this.boilerDetails()+this.monthlyChart()+`<section><h2>Historie odečtů</h2>${table(p.readings,[["date","Den"],["observed_at","Přesný čas"],["value","m³"],["meter","Plynoměr"],["source","Zdroj"],["method","Metoda"],["status","Status"],["id","ID pro opravu"]])}</section>`;
      case "accounting":return this.financeMarkup()+`<section><h2>Platby a předpisy</h2><p class="muted">Předpis a předpokládaná platba nezvyšují skutečně zaplacenou částku.</p>${table(p.events,[["date","Datum"],["role","Role"],["amount","Kč"],["verification","Ověření"],["id","ID"]])}</section><section><h2>Vyúčtování</h2>${table(p.invoices,[["number","Doklad"],["from","Od"],["to","Do výlučně"],["cost","Náklad Kč"],["result","Dokladové saldo Kč"],["id","ID"]])}</section><section><h2>Cenové úseky</h2>${table(p.tariffs,[["name","Tarif"],["from","Od"],["to","Do výlučně"],["commodity","Obchodní Kč/MWh"],["other","Ostatní Kč/MWh"],["fixed","Kč/měsíc"],["role","Role"],["id","ID"]])}</section>`;
      case "forecasts":return `<section><h2>Historie prognóz</h2><select id="snapshot">${p.snapshots.map((s,i)=>`<option value="${i}" ${i===(this._snapshotIndex??p.snapshots.length-1)?"selected":""}>${esc(s.retrieved_at)}</option>`).join("")}</select><p class="muted">Starší předpověď zůstává uložená. Přesnost lze hodnotit až za shodné dokončené období a doložené měření.</p></section>${this.chart()}`;
      case "editor":return this.editorMarkup();
      case "history":return `<section><h2>Import odečtů, faktury a účetního archivu</h2><p>XLSX / JSON / ZIP nejvýše 64 MiB; PDF nejvýše 8 MiB. Před importem ověříme identitu vybraného místa.</p><input type="file" id="file" accept=".xlsx,.json,.zip,.pdf"><button id="preview-import">Zkontrolovat soubor</button>${this._importPreview?`<div class="notice">Řádků: ${esc(this._importPreview.rows)}; odmítnutých: ${esc(this._importPreview.rejected)}<br>${esc(this._importPreview.warnings.join(", "))}</div>${this._importPreview.proposal?`<p>Částky z PDF jsou pouze návrh. Doklad nejprve uložte a účetní údaje samostatně potvrďte v Editoru.</p>${table(this._importPreview.proposal.candidates,[["kind","Význam"],["value","Hodnota"],["unit","Jednotka"],["context","Kontext dokladu"]])}`:""}<button id="commit-import" class="primary">Potvrdit import tohoto souboru</button>`:""}</section><section><h2>Soukromý export</h2><button id="export">Stáhnout účetní archiv JSON</button></section><section><h2>Doklady</h2>${p.artifacts.map(a=>`<p><button data-artifact="${esc(a.id)}">Stáhnout ${esc(a.filename)}</button> <span class="muted">${esc(a.acquired_at)}</span></p>`).join("") || "Žádné uložené originály."}</section><section><h2>Audit</h2>${table(p.audit.slice(-100),[["received_at","Čas"],["action","Akce"],["section","Oblast"],["id","ID"]])}</section>`;
      case "dashboard":return `<section><h2>Přidat do horní lišty Overview</h2><p>Jednoduchý přehled a čtecí detaily. Uložení aktualizuje i již vytvořenou MND šablonu a zachová cizí karty. Záloha Overview se před uložením stáhne do vašeho zařízení.</p><label>Název<input id="view-title" value="MND"></label><label>Cesta<input id="view-path" value="mnd"></label><button id="dashboard-preview">Vytvořit náhled</button>${this._preview?`<p class="muted">Chybějící entity: ${esc(this._preview.missing_entities.join(", ") || "žádné")}</p><h3>Náhled skutečných dat</h3><div id="dashboard-visual"></div><textarea readonly>${esc(JSON.stringify(this._preview.config,null,2))}</textarea><button id="dashboard-export">Stáhnout fragment views</button><button id="dashboard-save" class="primary" ${this._preview.missing_entities.length?"disabled":""}>Uložit MND v horní liště</button>`:""}</section>`;
      default:return "";
    }
  }
  navigation(){
    /* Karta používá stejný vzhled jako panel. V generovaném Overview jsou
     * odkazy skutečné HA cesty; panel přepíná interní obsah bez zápisu. */
    if(!this._admin&&this._config?.navigation)return `<nav aria-label="MND">${this._config.navigation.map(item=>`<a href="${esc(item.path)}" ${item.tab===this._tab?'class="active" aria-current="page"':""}>${esc(TABS[item.tab]||item.tab)}</a>`).join("")}</nav>`;
    return this._config?"":`<nav aria-label="MND">${Object.entries(TABS).filter(([key])=>["editor","accounting","history","forecasts","dashboard"].includes(key)).map(([key,title])=>`<button data-tab="${key}" class="${key===this._tab?"active":""}" ${key===this._tab?'aria-current="page"':""}>${title}</button>`).join("")}</nav>`;
  }
  render(){if(!this.shadowRoot)return;const p=this._detail?.place;
    // Zachování rozbalené úlohy se týká jen struktury UI. Obnova po zápisu
    // dále používá potvrzená data serveru a nemění účetní transakce.
    const editorItems=this.shadowRoot.querySelectorAll("[data-editor-section]");
    if(editorItems.length)this._editorOpen=[...editorItems].find(item=>item.open)?.dataset.editorSection||null;
    this.shadowRoot.innerHTML=`<style>${CSS}
main{padding:16px;padding-top:max(16px,env(safe-area-inset-top));padding-bottom:max(16px,env(safe-area-inset-bottom))}header{padding-bottom:12px}.brand strong{font-size:20px}.grid{grid-template-columns:repeat(2,minmax(0,1fr))}.card{min-width:0}.card .value{overflow-wrap:anywhere}.value{font-size:25px}.mark{width:36px;height:36px}nav{margin-bottom:16px}h1{font-size:20px;margin:0}</style><main>${this._admin?`<p><a href="${esc(this._detail?.device_url||"/config/devices")}">← Zpět na zařízení MND</a></p>`:""}<header><div class="brand"><div class="mark" aria-hidden="true">${BRAND_ICON}</div><div><strong>MND</strong><h1>${esc(this._admin?"Konfigurace odběrného místa":(p?.name||this._config?.title||"Přehled"))}</h1></div></div>${this._admin&&!this._place?`<div class="account-picker"><label>Registrovaný účet<select id="entry"><option value="">Vyberte účet</option>${(this._entries||[]).map(e=>`<option value="${esc(e.id)}" ${e.id===this._entry?"selected":""}>${esc(e.name)}</option>`).join("")}</select></label><label>Odběrné místo<select id="place">${(this._summary?.places||[]).map(p=>`<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select></label></div>`:""}</header>${this.navigation()}${this._message?`<div role="status" class="notice ${this._failed?"error":""}">${esc(this._message)}${this._failed?'<p><button id="retry-load">Zkusit znovu</button></p>':""}</div>`:""}${this.body()}${this.extraMarkup()}${this.portalMarkup()}${this._admin?`<footer class="muted">Revize archivu ${esc(this._detail?.revision??"—")}</footer>`:""}</main>`;
    this.shadowRoot.querySelectorAll("[data-tab]").forEach(b=>b.onclick=()=>{this._tab=b.dataset.tab;this.render();});
    this.shadowRoot.querySelectorAll("[data-entity]").forEach(b=>b.onclick=()=>this.dispatchEvent(new CustomEvent("hass-more-info",{bubbles:true,composed:true,detail:{entityId:b.dataset.entity}})));
    const visual=this.shadowRoot.getElementById("dashboard-visual");if(visual){const card=document.createElement("mnd-accounting-card");card.setConfig(accountingCard(this._preview.config.views[0].cards[0]));card.setAttribute("inert","");card.hass=this._hass;visual.append(card);}
    const on=(id,handler)=>{const element=this.shadowRoot.getElementById(id);if(element)element.onclick=()=>this.run(handler);};
    on("retry-load",()=>this.load({force:true}));
    on("accept-advances",async()=>{await this.command("accept_advances",{confirm:this.shadowRoot.getElementById("confirm-finance").checked,revision:this._detail.revision});this._detail=await this.command("detail");});
    this.shadowRoot.querySelectorAll("[data-finance-id]").forEach(b=>b.onclick=()=>{this._financeDetail=this._detail.place.portal_evidence[b.dataset.financeKind].rows.find(r=>r.id===b.dataset.financeId);this.render();});
    const fetchDocument=async(action,payload)=>{const saved=await this.command(action,payload);const response=await this._hass.fetchWithAuth(`/api/${DOMAIN}/artifact/${encodeURIComponent(this._entry)}/${encodeURIComponent(this._place)}/${saved.artifact}`);if(!response.ok)throw new Error("document_download_failed");this.download(await response.blob(),saved.filename,"application/octet-stream");};
    on("invoice-pdf",()=>fetchDocument("invoice_pdf",{document_id:this._financeDetail.id}));
    this.shadowRoot.querySelectorAll("[data-finance-export]").forEach(b=>b.onclick=()=>this.run(()=>fetchDocument("finance_export",{kind:b.dataset.financeExport})));
    const place=this.shadowRoot.getElementById("place");if(place)place.onchange=()=>{this._place=place.value;this._financeDetail=null;this._portalData=null;this._importPreview=null;this._importFile=null;this._invoiceArtifact=null;this._comparison=null;this._localForecast=null;this._snapshotIndex=null;this._preview=null;this._detail=null;this._loaded=false;this.render();this.load({force:true});};
    const entry=this.shadowRoot.getElementById("entry");if(entry)entry.onchange=()=>{this._entry=entry.value;this._financeDetail=null;this._portalData=null;this._importPreview=null;this._importFile=null;this._invoiceArtifact=null;this._comparison=null;this._localForecast=null;this._snapshotIndex=null;this._place=null;this._detail=null;this._summary=null;this._preview=null;this._detail=null;this._loaded=false;this.render();this.load({force:true});};
    const snapshot=this.shadowRoot.getElementById("snapshot");if(snapshot)snapshot.onchange=()=>{this._snapshotIndex=Number(snapshot.value);this.render();};
    const nowButton=this.shadowRoot.getElementById("meter-check-now");
    if(nowButton)nowButton.onclick=()=>{
      // ISO s časovým posunem zachová jednoznačný okamžik i v den změny času.
      nowButton.closest("form").elements.namedItem("at").value=new Date().toISOString();
    };
    this.shadowRoot.querySelectorAll("form").forEach(form=>form.onsubmit=event=>{event.preventDefault();this.run(async()=>{
      const section=form.dataset.section;const definition=FORMS.find(f=>f.section===section);const record={};
      for(const f of definition.fields){const input=form.elements.namedItem(f.name);if(f.type==="checkbox")record[f.name]=input.checked;else if(["flow","power","energy","demand"].includes(f.type))record[f.name]=input.value;else if(input.value.trim()!=="")record[f.name]=input.value.trim();else if((f.type==="decimal"&&!["flow_max_age","boiler_max_age"].includes(f.name)) || (section==="settings"&&f.name==="opening_credit"))record[f.name]=null;}
      if(section==="meter_check")this._meterDraft={entry:this._entry,place:this._place,values:{...record}};
      if(!["settings","boiler","calibration","meter_check"].includes(section))record.id=globalThis.crypto.randomUUID();
      await this.command("edit",{section,record,revision:this._detail.revision});
      if(section==="meter_check")this._meterDraft=null;
      this._detail=await this.command("detail");
      this._message=section==="meter_check"?this.text("Kontrolní bod byl uložen."):"Záznam byl uložen.";
    });});
    on("preview-import",async()=>{const file=this.shadowRoot.getElementById("file").files[0];if(!file)throw new Error("Vyberte soubor.");this._importFile=file;this._importPreview=await this.upload(file,true);});
    on("commit-import",async()=>{const saved=await this.upload(this._importFile,false);this._invoiceArtifact=saved.artifact;this._importPreview=null;this._importFile=null;this._detail=await this.command("detail");this._message="Import byl uložen.";});
    on("export",async()=>this.download(JSON.stringify(await this.command("export"),null,2),"mnd-archive.json","application/json"));
    this.shadowRoot.querySelectorAll("[data-artifact]").forEach(b=>b.onclick=()=>this.run(async()=>{const response=await this._hass.fetchWithAuth(`/api/${DOMAIN}/artifact/${encodeURIComponent(this._entry)}/${encodeURIComponent(this._place)}/${b.dataset.artifact}`);if(!response.ok)throw new Error("Doklad nelze stáhnout.");this.download(await response.blob(),"mnd-document","application/octet-stream");}));
    on("dashboard-preview",async()=>{this._preview=await this.command("dashboard",{title:this.shadowRoot.getElementById("view-title").value,path:this.shadowRoot.getElementById("view-path").value});this._overview=await this._hass.callWS({type:"lovelace/config"}).catch(()=>null);});
    on("dashboard-export",async()=>this.download(JSON.stringify(this._preview.config,null,2),"mnd-views.yaml","application/yaml"));
    on("dashboard-save",async()=>{if(!this._overview)throw new Error("Overview nelze upravit; použijte export fragmentu.");this.download(JSON.stringify(this._overview,null,2),"mnd-overview-pred-upravou.json","application/json");await addViews(msg=>this._hass.callWS(msg),this._overview,this._preview.config.views,{update:true});this._message="Pohledy byly přidány a uložený výsledek ověřen.";this._preview=null;});
    const common=this.shadowRoot.getElementById("common-plan");if(common)common.oninput=()=>{if(this.shadowRoot.getElementById("same-plan").checked)this.shadowRoot.querySelectorAll('[data-month] input[name="prescribed"]').forEach(input=>input.value=common.value);};
    on("save-advances",async()=>{const rows=[...this.shadowRoot.querySelectorAll("[data-month]")].map(row=>({month:row.dataset.month,prescribed:row.querySelector('[name="prescribed"]').value,paid:row.querySelector('[name="paid"]').value,paid_on:row.querySelector('[name="paid_on"]').value}));await this.command("edit",{section:"advance_grid",record:{id:crypto.randomUUID(),rows},revision:this._detail.revision});this._detail=await this.command("detail");});
    on("readings-export",async()=>{await this.command("readings_export",{start:this.shadowRoot.getElementById("export-from").value,end:this.shadowRoot.getElementById("export-to").value});this._detail=await this.command("detail");this._message="Odečty i originál byly uloženy.";});
    on("portal-profile",async()=>{this._portalData=await this.command("portal_profile");this._portalKind="Zákaznický profil MND";});
    on("portal-payments",async()=>{this._portalData=await this.command("portal_payments",{offset:0});this._portalKind="Platební přehled MND";});
    this.shadowRoot.querySelectorAll("[data-document]").forEach(b=>b.onclick=()=>this.run(async()=>{await this.command("portal_document",{document_id:b.dataset.document});this._detail=await this.command("detail");this._message="Originál dokumentu je uložen v soukromém archivu.";}));
    for(const [id,forget] of [["cloud-logout",false],["cloud-forget",true]])on(id,async()=>{await this.command("cloud_logout",{forget});this._portalData=null;this._message="Relace MND byla odhlášena. Účetní archiv zůstává dostupný.";});
    on("cloud-refresh",async()=>{const result=await this.command("cloud_refresh");this._message=result.status;this._detail=await this.command("detail");});
    on("history-start",async()=>{await this.command("history_start");this._summary=await this.command("summary");});
    on("history-cancel",async()=>{await this.command("history_cancel");this._summary=await this.command("summary");});
    on("recorder-history",async()=>{await this.command("recorder_history",{start:this.shadowRoot.getElementById("recorder-from").value,end:this.shadowRoot.getElementById("recorder-to").value});this._summary=await this.command("summary");});
    on("compare-measurement",async()=>{this._comparison=await this.command("compare_measurement",{snapshot:this._snapshotIndex??this._detail.place.snapshots.length-1,period:Number(this.shadowRoot.getElementById("comparison-period").value),confirm_period:this.shadowRoot.getElementById("confirm-period").checked});});
    on("compare",async()=>{this._comparison=await this.command("compare_forecast",{snapshot:this._snapshotIndex??this._detail.place.snapshots.length-1,period:Number(this.shadowRoot.getElementById("comparison-period").value),invoice:this.shadowRoot.getElementById("comparison-invoice").value,confirm_period:this.shadowRoot.getElementById("confirm-period").checked});});
    on("local-forecast",async()=>{this._localForecast=await this.command("local_forecast",{start:this.shadowRoot.getElementById("forecast-from").value,end:this.shadowRoot.getElementById("forecast-to").value});});
    on("backup",async()=>{const include=this.shadowRoot.getElementById("backup-documents").checked;const response=await this._hass.fetchWithAuth(`/api/${DOMAIN}/backup/${encodeURIComponent(this._entry)}/${encodeURIComponent(this._place)}?documents=${include?1:0}`);if(!response.ok)throw new Error("Zálohu nelze vytvořit; ověřte dostupnost originálů.");this.download(await response.blob(),"mnd-private-backup.zip","application/zip");});
    on("csv",async()=>{const result=await this.command("csv");this.download(result.content,"mnd-readings.csv","text/csv;charset=utf-8");});
    // Po změně zdrojů se potvrzení vztahu musí znovu výslovně zaškrtnout;
    // pouhé přejmenování entity nemění uloženou registry identitu.
    const settingsForm=this.shadowRoot.querySelector('form[data-section="settings"]');
    if(settingsForm)for(const name of ["source_entity","source_mode","history_source_entity","history_unit_m3","segment"]){
      const invalidate=()=>{
        settingsForm.elements.namedItem("history_link_confirmed").checked=false;
      };
      for(const event of ["input","change"])settingsForm.elements.namedItem(name)?.addEventListener(event,invalidate);
    }
    const boilerForm=this.shadowRoot.querySelector('form[data-section="boiler"]');
    if(boilerForm)boilerForm.onchange=()=>this.updateLiveMetrics();
    this.updateLiveMetrics();void this.mountHistory();
    if(this._admin&&this._tab==="editor"&&this._editorFocus){
      const target=this.shadowRoot.querySelector(`form[data-section="${this._editorOpen}"] [name="${this._editorFocus}"]`);
      target?.focus({preventScroll:true});target?.scrollIntoView?.({block:"center"});this._editorFocus=null;
    }
    if((this._hass?.language || "cs").startsWith("en")){const walk=node=>{for(const child of node.childNodes){if(child.nodeType===3&&node.tagName!=="TD"){const key=child.textContent.trim();if(EN[key])child.textContent=child.textContent.replace(key,EN[key]);else for(const [cs,en] of [["Neznámé díly nejsou nuly.","Unknown components are not zero."],["Řádků:","Rows:"],["odmítnutých:","rejected:"],["Chybějící entity:","Missing entities:"],["žádné","none"],["Odchylka výhledu minus skutečnost:","Forecast minus actual:"],["Odhad zbývajících nákladů:","Estimated remaining cost:"],["Odhad výsledku období:","Estimated period outcome:"],["Místní návrh měsíční zálohy:","Local suggested monthly advance:"],["Stáhnout ","Download "]])child.textContent=child.textContent.replace(cs,en);}else if(child.nodeType===1&&child.tagName!=="STYLE"&&child.tagName!=="TEXTAREA"&&child.tagName!=="PRE")walk(child);}};walk(this.shadowRoot);}
  }
  async upload(file,preview){if(file.size>64*1024*1024)throw new Error("Soubor je větší než 64 MiB.");const response=await this._hass.fetchWithAuth(`/api/${DOMAIN}/import/${encodeURIComponent(this._entry)}/${encodeURIComponent(this._place)}?filename=${encodeURIComponent(file.name)}&preview=${preview?1:0}`,{method:"POST",body:file});const result=await response.json();if(!response.ok)throw new Error(result.error || "Import selhal.");return result;}
  download(value,name,type){const blob=value instanceof Blob?value:new Blob([value],{type});const url=URL.createObjectURL(blob);const link=document.createElement("a");link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
}
class MndPanel extends MndSurface {constructor(){super();this._admin=true;this._tab="editor";}}
class MndCard extends MndSurface {
  setConfig(config){
    if(!config.entry_id||!config.place)throw new Error("entry_id and place required");
    const changed=this._config?.entry_id!==config.entry_id||this._config?.place!==config.place;
    this._config=config;this._tab=config.tab||"overview";
    if(changed){this._request++;this._loaded=false;this._detail=null;this._financeDetail=null;this._entry=config.entry_id;this._place=config.place;if(this._hass&&this.isConnected)this.load({force:true});}
  }
  getCardSize(){return 6;}
}
if(globalThis.customElements){if(!customElements.get("mnd-accounting-panel"))customElements.define("mnd-accounting-panel",MndPanel);if(!customElements.get("mnd-accounting-card"))customElements.define("mnd-accounting-card",MndCard);}
