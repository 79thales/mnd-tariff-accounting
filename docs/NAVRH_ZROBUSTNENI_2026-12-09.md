# Návrh zpřesnění a zrobustnění MND

Stav: návrh z 9. 12. 2026, bez změny runtime nebo nasazení. Vychází z ověření
živé verze 1.0.3 a jejího publikovaného zdrojového kódu. Pracovní kopie je
starší; následná implementace musí začít porovnáním s vydanou verzí a zachovat
rozpracované soubory uživatele. Soukromé stavy a částky jsou pouze v záloze HA.

## 1. Zjištěné skutečnosti

- MND je nastavené na šestihodinový polling. Minutové místní přepočty ale
  volají `async_set_updated_data`, které v provozním HA ruší a znovu plánuje
  další obnovu. Pravidelný lokální přepočet tedy odsouvá načtení MND.
- Neplatná autentizace za běhu rovnou spustí reauth. Přihlášení uloženými
  údaji se nyní zkouší při startu, ne automaticky při ztrátě běžící relace.
- Po obnovení přihlášení byly nové podklady MND načteny. Dnešní odečet
  ale vlastní orientační výpočet ještě nepřevzal: pracuje s posledním
  odečtem před dneškem. Portál poskytuje pouze datum, nikoli fyzický čas.
- Dashboard neodlišuje dostatečně čas načtení, poslední použitou kotvu,
  čas použitého HA měření a čas přepočtu. Nově načtený doklad tak působí,
  jako by již vstoupil do obou modelů.
- Krátká nedostupnost senzoru v okamžiku fyzického odečtu je doložená.
  Shodné hodnoty před výpadkem a po něm nedokládají nepřerušené měření.
- Je doložen rozpor mezi spotřebou podle fyzických odečtů a HA; příčina
  není prokázána. Z rozdílu nelze odvodit nový faktor pulsu.

Zdroj chování plánovače: [HA 2026.12.1, update_coordinator.py](https://github.com/home-assistant/core/blob/2026.12.1/homeassistant/helpers/update_coordinator.py).
Zdroj integrace: [MND v1.0.3](https://github.com/79thales/mnd-tariff-accounting/tree/v1.0.3/custom_components/mnd_tariff_accounting).

## 2. P0 — nezávislé načítání MND

Oddělit plánovač cloudu od publikování místních výsledků. Senzorová událost,
minutový přepočet ani otevření dashboardu nesmějí změnit termín cloudu.
Zachovat šestihodinový interval; po startu provést jedno načtení, pokud je
relace dostupná. Ruční obnova se připojí k již běžící úloze stejného účtu.

Pro každý druh podkladu evidovat poslední pokus, poslední úspěch a chybu.
Další termín řídí samostatný plánovač. Za běhu používat monotónní čas,
uložené časy zobrazovat v časovém pásmu HA. Po restartu určit nový termín
z uloženého úspěchu; zpoždění nesmí vyvolat souběžnou sérii doháněcích volání.

Jedna cloudová úloha na účet, časové limity požadavků, omezené opakování
přechodných chyb a respektování Retry-After. Selhání jednoho zdroje zachová
ostatní i předchozí platná data. Unload odpojí časovače, zruší a vyčká běžící
úlohy. Zápis archivu zůstane atomický.

Místní průtok dál reaguje na události, historie se dotahuje přibližně po
10 minutách a dashboard po 30 sekundách. Dostupnost uzavřené hodinové statistiky
se nesmí zaměnit za okamžité měření celého dne.

## 3. P0 — obnova přihlášení bez zbytečného zadávání hesla

Při prokázané ztrátě relace nejprve jednou zkusit nové přihlášení, ale pouze
s již uloženými údaji a při zachování uživatelovy volby jejich ukládání.
Potom nejvýše jednou zopakovat původní pouze čtecí požadavek. Souběžné
požadavky sdílejí jedinou obnovu přihlášení, nevytvářejí přihlašovací smyčku.

Chybějící údaje, odmítnuté přihlášení nebo nutná interakce vyvolají reauth.
HTTP 403 bez dalšího důkazu nerozlišuje ztrátu relace a zakázaný zdroj;
neoznačovat jej automaticky za nesprávné heslo. Rate limit a výpadek serveru
nejsou důvodem k opakovaným loginům. Žádné automatické obcházení CAPTCHA
nebo dalšího ověření. Heslo ani token nejsou v diagnostice nebo exportu.

## 4. P0 — fyzický odečet a přírůstek HA

Oddělit datum portálu, čas fyzického odečtu, čas odeslání a čas převzetí.
Čas známý od uživatele připojit jako samostatnou doloženou informaci ke
konkrétnímu místu, měřidlu a verzi odečtu; nepřepsat původní denní přesnost
odpovědi MND na údaj, který údajně poskytl dodavatel.

V konfiguraci místa umožnit doplnění času fyzického odečtu a kontrolu
souběžného čítače HA. Následně zobrazit ve čtecím detailu:

- předchozí a nový fyzický stav, období a přesnost jejich časů;
- rozdíl MND v m³, přírůstek HA za stejné hranice, rozdíl m³ a procenta;
- zdroj senzoru, jednotku, segment, případný reset a výpadky;
- přesné porovnání, nebo doložené rozpětí a konkrétní důvod nejistoty.

Znaménko definovat jako HA minus fyzický přírůstek; procenta vztáhnout
k fyzickému přírůstku. Při nulovém jmenovateli procento není definované.
Den bez známého času vyhodnocovat v rozsahu možných hraničních stavů,
nikoli proti libovolně zvolenému dnešnímu okamžiku.

Nový fyzický odečet má přednost od vlastní hranice. Navazující senzorové
přírůstky se přidávají pouze s doloženou návazností. Při výpadku právě kolem
kotvy se nesmí předstírat přesný souběžný vzorek; nabídnout orientační
spárování s popsanou nejistotou, nebo ponechat výsledek neúplný.

Původní rozdíl zachovat v auditu před založením nové kotvy. Nepřepisovat
historii senzoru, nenásobit ji procentem zjištěné odchylky a nesčítat
pulsní zdroj s jeho odvozenou objemovou entitou. Nová kotva neopravuje
automaticky reprezentativnost staršího sezónního profilu.

Pokud údaj zadaný uživatelem nesouhlasí s aktuálně přijatým odečtem MND,
zobrazit obě verze a jejich původ. Neslučovat je potichu do jediné kotvy.

## 5. P0 — aktuální prognóza a srozumitelný dashboard

Obě částky jsou odhady výsledku stejného účetního období, nikoli dvě ceny
plynu. Druhá částka není peněžní prognóza převzatá od dodavatele: integrace
oceňuje jeho odhad spotřeby vlastním doloženým cenovým modelem.

Navržené hlavní popisky:

| Současný význam | Nové označení a povinné údaje |
| --- | --- |
| Vlastní výsledek | **Náš výpočet podle odečtů a měření HA**. Odhad přeplatku/nedoplatku, použitý odečet MND, měření do a výsledek přepočten. |
| Výsledek podle energie MND | **Náš výpočet z prognózy spotřeby MND**. Odhad přeplatku/nedoplatku, předpověď MWh a čas jejího načtení. |
| Poslední měření | **Výpočet zahrnuje měření do {datum a čas}**. Nejde o čas načtení stránky. |
| Čerstvý import | **Podklady MND načteny {datum a čas}**. Odděleně uvést datum fyzického odečtu. |

U obou výsledků ukázat v detailu stejný rozklad: spotřeba dosud, předpověď
zbytku a celku, náklady celkem, skutečné platby, očekávané zbývající platby
a jejich předpoklady. Vše v totožných jednotkách, hranicích, cenové bázi a DPH.
Pokud se liší i platební nebo cenové podklady, rozdíl nesvádět pouze na spotřebu.

Na hlavní stránce krátké stavové sdělení; technické odstavce přesunout
do „Proč se výsledky liší?“ a do podrobností. Administrace zůstává
v konfiguraci konkrétního místa.

### Přesné texty podle příčiny

| Situace | Znění |
| --- | --- |
| Nový odečet už stažen, vlastní model jej nepoužil | „Nový odečet MND z {datum} zatím není zahrnutý do tohoto výpočtu. Použitý odečet: {datum}. Důvod: {konkrétní důvod}.“ |
| MND zná jen den | „MND neposkytlo čas fyzického odečtu. Porovnání s HA má časovou nejistotu.“ Odkaz na doplnění času v konfiguraci. |
| Nedostupnost v hranici | „V čase odečtu nebyl senzor dostupný. Nejbližší platné měření před: {čas}; po: {čas}. Přesné spárování není doložené.“ |
| Chybí výchozí vzorek pro novou hodinu | „Přírůstek po {čas} nelze ověřit, protože chybí návazný výchozí vzorek. Do dosavadní spotřeby se nepřičetl; neověřený čas zůstává v odhadu.“ |
| Rozpor historie | „Za {od–do} uvádějí fyzické odečty {A m³}, HA {B m³ nebo rozsah}. Rozdíl {C m³}. Pro sezónní profil je použito {pravidlo}; původní měření zůstalo zachované.“ |
| MND zastaralé / nepřihlášené | „Zobrazeny podklady MND načtené {čas}. Novější data nejsou dostupná: {důvod}.“ Připojit stav dalšího pokusu nebo odkaz na reauth. |

Nedostupný senzor není nulový průtok. Je-li užitečná poslední známá hodnota,
uvést ji pouze s vlastním časem a označením „poslední známá“. Poslední úspěšné
stažení MND samo nedokládá, že každý model převzal nejnovější odečet.

Prostá změna nápisu nesmí skrýt nesrovnatelnou datovou bázi. Současně změnit
výpočet, který nový dnešní odečet odkládá: s doloženým časem jej použít
ihned; bez něj přiznat nejistotu, dosavadní kotvu a důvod nepřevzetí.

## 6. P1 — kvalita prognózy a dohledatelnost

Oddělit měřené, dodavatelské a interpolované dny. U každého budoucího měsíce
uvést rozsah podkladů, počet dnů a podíl interpolace. Částečný minulý leden
není automaticky reprezentativní zimou. Jedna procentní tolerance nevytváří
statistický interval spolehlivosti; nejistotu kvantifikovat až z doložených
zpětných vyhodnocení. Ta musí používat pouze data dostupná v čase předpovědi.

Uložit revizi vstupů a verzi metody pro každý výhled. Nový odečet může změnit
prognózu, ale nesmí přepsat starší uložené výhledy. Originální faktura má
za svůj interval přednost a náklady se neúčtují podruhé. Budoucí regulované
ceny, převod m³ na MWh a poměrné stálé platby mají vlastní označení nejistoty.

Verzi zobrazovanou integrací, manifest a tag sjednotit; publikovaný kód
obsahuje i starou konstantu VERSION. Existující entity a jejich historie
zůstávají zachované. Bez změny identity dat neprovádět destruktivní migraci.

## 7. Povinné přejímací scénáře

1. Přes šest hodin lokálních událostí a minutových přepočtů skutečně proběhne
   cloudový refresh; počet síťových volání se ověří nad reálným plánovačem HA.
2. Souběh časovače a ruční obnovy nevytvoří dvě úlohy nebo souběžné loginy.
3. Expirace relace s uloženými údaji vyvolá jeden login a jedno opakování čtení.
4. Chybějící heslo nebo interaktivní ověření vyvolá čitelný reauth bez smyčky.
5. 403, 429 a výpadek serveru mají rozlišené chování; částečný výsledek se neztratí.
6. Restart a unload nezanechají duplicitní časovače ani zápis po uzavření archivu.
7. Nový dnešní odečet s doloženým časem ovlivní vlastní model ještě tentýž den.
8. Denní odečet bez času vrací nejistotu hranic, nikoli falešně přesná procenta.
9. Výpadek právě v kotvě, reset, změna jednotky nebo měřidla přeruší přesné párování.
10. Souhlasná hodnota před výpadkem a po něm nepovýší chybějící vzorek na přesný.
11. Rozdílný ručně uvedený a dodavatelský stav vytvoří viditelný konflikt.
12. Po nové kotvě se uchová starý rozdíl a navazující spotřeba se nezapočte dvakrát.
13. Oba výhledy vysvětlí rozdíl spotřeby, ceny i plateb; shodné vstupy dávají shodný výsledek.
14. Originální faktura přebije model ve vlastním rozsahu bez dvojího účtování.
15. UI jasně rozlišuje časy, stará data, neúplný výpočet a nedostupný senzor.
16. Generate dashboard, přibalená šablona i existující dashboard zachovají
    hlavní view, detaily, horní navigaci a ostatní karty. Uložená metadata se ověří.

Testy používají syntetická data. Ověřit deklarované minimum i aktuální stable
HA s odpovídajícím pluginem, doménové a frontendové regrese, HACS/Marketplace
validaci a Hassfest podle aktuálních pravidel projektu. Před testy ověřit
prostředí; již úspěšný nezměněný stav bez důvodu neopakovat.

## 8. Doporučené pořadí realizace

Nejdříve oddělený polling a obnova relace. Poté párování nového odečtu,
okamžitý přepočet a přesné popisky jako jeden celek. Nakonec rozšířená
kontrola sezónního profilu a historické ověřování prognóz.

Navržená opravná verze je 1.0.4, pokud v okamžiku implementace nenaváže
na novější vydání. Před releasem provést všechny předepsané kontroly, nový
neměnný tag a ověřený draft. Živý upgrade řešit přes skutečný Marketplace
po ověření evidované i běžící verze a v rámci aktuálního oprávnění uživatele.
Tento návrh sám nepředstavuje nasazení ani pokyn k restartu HA.
