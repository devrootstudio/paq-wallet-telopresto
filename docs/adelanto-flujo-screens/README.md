# Flujo Adelanto de Salario — capturas (dev)

Un producto por URL: `/adelanto` (flujo de siempre, desembolso en el Paso 3) y `/telopresto` (flujo con avales: Paso 3b y "en revisión"). `/` redirige a `/adelanto` con la misma query.

Generadas con `/adelanto?devStep=` (0..5) y `/telopresto?devStep=` (3, 3b, 3c) en modo desarrollo. Regenerar: `BASE_URL=http://localhost:3020 node scripts/capture-wizard-screens.mjs`.

## Paso 0 — Teléfono

URL: `/adelanto?devStep=0`

![](paso-0-telefono.png)

## Paso 1 — Formulario

URL: `/adelanto?devStep=1`

![](paso-1-formulario.png)

## Paso 2 — Código SMS

URL: `/adelanto?devStep=2`

![](paso-2-codigo-sms.png)

## Paso 3 — Aprobación / monto (/adelanto)

URL: `/adelanto?devStep=3`

![](paso-3-aprobacion-monto.png)

## Paso 4 — Éxito

URL: `/adelanto?devStep=4`

![](paso-4-exito.png)

## Paso 5 — Error

URL: `/adelanto?devStep=5`

![](paso-5-error.png)

## Paso 3 — /telopresto (Solicitar aval)

URL: `/telopresto?devStep=3`

![](paso-3-ruta-aval.png)

## Paso 3b — Avales

URL: `/telopresto?devStep=3b`

![](paso-3b-avales.png)

## Paso 3b — Errores de validación

URL: `/telopresto?devStep=3b`

![](paso-3b-avales-errores.png)

## Paso 3c — En revisión

URL: `/telopresto?devStep=3c`

![](paso-3c-en-revision.png)
