# Sistema de Ventas y Cocina — Roticería

Aplicación web local en tiempo real para gestionar ventas en caja, control de stock por turno, cierre de caja diario y pantalla de cocina (KDS) conectada por red WiFi local.

## Requisitos
- **Node.js 24+** (incluye `node:sqlite` y servidor HTTP sin dependencias externas).

## Inicio rápido
1. Ejecutar `iniciar_roticeria.bat` (o correr `npm start` en la carpeta del proyecto).
2. En la PC de caja abrir `http://localhost:3000`.
3. En la tablet o celular de cocina (conectado al mismo WiFi), abrir la URL de red local que muestra el sistema al iniciar (por ejemplo `http://192.168.1.X:3000/cocina.html`).

## Flujo de desarrollo
Este proyecto se desarrolla por ramas por etapa integradas a `main` una vez verificadas.
