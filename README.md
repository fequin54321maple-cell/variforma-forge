# Variforma Forge

Simulador visual de flow forming / metal spinning de rines, estilo FORGE simplificado. Aplicación web estática, 100% local en el navegador: ningún archivo se sube a servidores.

## Funciones

- Carga de **mandril** y **preforma** desde `.STP` / `.STEP` (sección meridiana), `.DXF` 1:1 o definición paramétrica.
- Lectura del programa NC Variforma (`.NCD` / `.NC` / `.TXT`) con pasadas P1, P2, … activables, radio de nariz y offsets **F2** por herramienta (X, Z del NC = centro del radio de nariz; X en diámetro).
- Motor de flow forming: el rodillo reduce el espesor y el volumen desplazado **estira axialmente** la pared (conservación de volumen), pasada por pasada.
- Mapas de calor: esfuerzo (MPa), reducción (%), deformación plástica (ε), espesor (mm) y riesgo / contacto.
- Aleaciones editables: A356 (fundido), 6061-O, 6061-T6, con temperatura.
- Fuerza estimada del rodillo (Fr, Fa) y mini-gráfica de carga.
- Alertas: colisión rodillo–mandril, sobre-reducción / desgarre, cambio brusco de espesor / arruga.
- Vistas **2D + 3D**, **Solo 2D**, **Solo 3D**; cortes 3D 360° / 270° / 180°; modo **1 cabeza / 2 cabezas**; **Plano claro CAD**.
- Reproducción: Play/Pausa, velocidad, slider, salto por pasada.
- Exportar **PNG**, **CSV** y **DXF 1:1** con **Guardar como** (diálogo nativo en PC; nombre + "Guardar en Archivos" en iPhone).
- **2 cabezas**: un programa NC por cabeza (o un archivo con `(HEAD1)`/`(HEAD2)`), sincronizados en la misma línea de tiempo con las esperas M100–M199.
- **Cambio de herramienta**: cada `Txxyy` cambia el radio de nariz, el diámetro del rodillo y el offset F2. Tabla editable guardada en el navegador.
- **Diecoat**: `M9` enciende y `M10` apaga el rociado, que deja una capa visible sobre la superficie pintada.
- Lista de eventos con salto, lectura en vivo de X/Z/F/S y línea NC por cabeza, y aviso cuando el rodillo no toca la pieza.
- Demo sintética incluida (mandril, preforma y NC inventados, para 1 y 2 cabezas).

## Desarrollo

```bash
npm ci
npm run dev
npm run build
```

Los resultados son estimaciones geométrico-mecánicas para visualización, no sustituyen una simulación FEM.
