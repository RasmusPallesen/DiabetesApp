# DiabetesApp

Strømlinet visning af glukose, insulin og kulhydrater på diabetes.hookup.dk. Inspireret af Nightscout.

**Appen er kun til overblik.** Den må ikke bruges til at dosere insulin efter, og den erstatter ikke alarmerne i Dexcom og Loop. Alarmlyden i appen virker kun, mens siden er åben, og varsler på telefonen kan blive forsinket.

## Hvor data kommer fra

| Kilde | Leverer | Hvordan |
|---|---|---|
| Loop | Insulin, kulhydrater, basal, prognose, pumpe og glukose | Loop sender direkte til appen |
| Dexcom (valgfri) | Glukose og trendpil | Appen henter fra Dexcom Share, også når Loop-telefonen er uden net |

Loops indbyggede tjeneste "Nightscout" kan sende til en valgfri adresse. Appen svarer på de samme kald, så en Nightscout-server er ikke nødvendig. Data ligger i en SQLite-database på serveren i to år, så der kan laves rapporter. Loop sender selv op til 90 dages historik, når tjenesten tilsluttes.

## Graf

Knib med to fingre eller brug plus og minus for at zoome fra 1 til 24 timer. Træk med to fingre for at se tilbage; "Til nu" går tilbage. Under grafen vælges, om prognosen vises 0 til 6 timer frem. Valgene huskes på enheden.

## Rapport

"Se rapport" på forsiden (`/rapport`) viser 7, 14, 30 eller 90 dage: tid i målområdet, gennemsnit, GMI, udsving, lave episoder, døgnprofil, insulin, kulhydrat og en oversigt dag for dag. Den kan udskrives eller gemmes som PDF. Enheder med varsler slået til får ugens rapport som varsel mandag kl. 8. Grænser og mål følger den internationale konsensus om tid i målområdet.

Appen modtager kun. Den kan ikke sende bolus, kulhydrater eller tilsidesættelser til Loop, og den kan ikke bruges til at gendanne Loops indstillinger.

Dexcom Share er uofficiel og kan ændre sig uden varsel. Dexcoms officielle API leverer data med timers forsinkelse.

## Forbind Loop

1. Notér adressen og API Secret på den nuværende Nightscout, så I kan skifte tilbage.
2. Slet tjenesten Nightscout under Services i Loop, og tilføj den igen.
3. Skriv `https://diabetes.hookup.dk` som Site URL og `LOOP_SECRET` fra `.env` som API Secret.

Slet og tilføj, i stedet for kun at rette adressen. Så sender Loop også de data og den basalprofil, der allerede ligger på telefonen. Loop kan kun sende til én Nightscout-adresse ad gangen.

## Automatisk eller manuel

Over tallet står, om Loop kører automatisk eller manuelt (Closed Loop er slået fra). Loop sender indstillingen, når den ændres, og når tjenesten tilføjes. Kun indstillingen tæller: nogle udgaver af Loop melder også deres doseringsforslag som givet, når Closed Loop er slået fra. Har Loop ikke meldt sig i 15 minutter, vises tilstanden som ukendt.

## Udskiftning og natbord

Pumpen skiftes efter 72 timer og CGM-sensoren efter 10 dage. Appen varsler 8 og 24 timer før og igen 1 time før. Tiderne ændres i `.env` (se `.env.example`). Skiftene kommer fra Loop, som kun sender dem, når en ny pumpe eller sensor startes. Mangler et skift, så tryk på alderen i appen, og angiv det selv. Slettes tjenesten i Loop og tilføjes igen, sender Loop de seneste 90 dages skift. Loops simulatorer melder ikke skift.

Knappen Natbord viser kun tal og pil på sort. Adressen `/#natbord` åbner visningen direkte.

## Varsler når appen er lukket

Serveren tjekker hvert minut og sender krypterede varsler (Web Push) til de enheder, der har slået dem til nederst i appen. På iPhone skal siden først føjes til hjemmeskærmen og åbnes derfra.

| Varsel | Gentages |
|---|---|
| Under 3,0 mmol/L | hvert 5. minut |
| Under 3,9 mmol/L | hvert 15. minut, medmindre tallet stiger |
| Lavt på vej: Loop forventer under 3,9 inden for 30 minutter, eller faldet peger derhen | én gang pr. episode; hvert 15. minut, hvis der ventes under 3,0 |
| Over 14,0 mmol/L | hver time |
| Ingen målinger i 20 minutter | hver time |
| Loop har ikke kørt i 30 minutter | hver time |
| Loop har meldt fejl i mindst 15 minutter | hver time |
| Closed Loop er slået fra | med det samme og derefter hver 3. time |
| Pumpen har været på pause i mindst 10 minutter | hver halve time |
| Under 20 enheder i pumpen | én gang, kun kl. 7 til 22 |
| Under 10 enheder i pumpen | én gang, også om natten |
| Pumpe eller CGM udløber om 1 time | én gang hver, også om natten |
| Pumpe eller CGM skal snart skiftes, og når tiden er gået | én gang hver, kun kl. 7 til 22 |

Lydløs og fokus kan holde varslerne tilbage, og de kommer ikke, hvis serveren eller internettet er nede. De erstatter ikke alarmerne i Dexcom og Loop.

## Test med en anden Loop

    bash deploy/install.sh test
    bash deploy/install.sh drift

I testtilstand viser appen en tydelig markering, bruger egen nøgle og egen database og henter ikke fra Dexcom. Efter skift til drift bliver test-telefonen afvist, og testdata vises ikke. Testdata ligger i `glukose.db`, driften i `drift.db`.

## Prøv med opdigtede data

    npm run demo

Åbn derefter http://localhost:3000. Kræver Node 22.13 eller nyere og ingen pakker.

## Installér på serveren

DNS: `diabetes.hookup.dk` skal have en A-record til serveren.

    git clone https://github.com/RasmusPallesen/DiabetesApp /opt/diabetesapp
    cd /opt/diabetesapp
    bash deploy/install.sh

Scriptet spørger efter adgangskoderne, gemmer dem i `.env` på serveren og viser, hvad der skal skrives i Loop. Opdatering: `git pull && bash deploy/install.sh`. Andre indstillinger, fx grænser, står i `.env.example`.

## Test

    npm test
