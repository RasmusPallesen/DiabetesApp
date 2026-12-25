# DiabetesApp

Strømlinet visning af glukose, insulin og kulhydrater på diabetes.hookup.dk. Inspireret af Nightscout.

**Appen er kun til overblik.** Den må ikke bruges til at dosere insulin efter, og den erstatter ikke alarmerne i Dexcom og Loop. Alarmlyden i appen virker kun, mens siden er åben.

## Hvor data kommer fra

| Kilde | Leverer | Hvordan |
|---|---|---|
| Dexcom | Glukose og trendpil | Dexcom Share, hvert 5. minut |
| Loop | Insulin, kulhydrater, basal, prognose, pumpe | Loop afleverer til Nightscout, og appen læser det derfra |

Loop har ingen grænseflade, som en hjemmeside kan læse direkte. Derfor skal Nightscout blive ved med at køre. Svarer Dexcom ikke, bruges glukosemålingerne fra Nightscout.

Dexcom Share er uofficiel og kan ændre sig uden varsel. Dexcoms officielle API leverer data med timers forsinkelse.

## Prøv med opdigtede data

    npm run demo

Åbn derefter http://localhost:3000. Kræver Node 22.9 eller nyere og ingen pakker.

## Installér på serveren

DNS: `diabetes.hookup.dk` skal have en A-record til serveren.

    git clone https://github.com/RasmusPallesen/DiabetesApp /opt/diabetesapp
    cd /opt/diabetesapp
    bash deploy/install.sh

Scriptet spørger efter adgangskoderne og gemmer dem i `.env` på serveren. Opdatering: `git pull && bash deploy/install.sh`. Andre indstillinger, fx grænser, står i `.env.example`.

## Test

    npm test
