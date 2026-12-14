# ⚡ aBitP2P — Non-Custodial Bitcoin P2P Telegram Bot

**aBitP2P** es un bot de Telegram diseñado para facilitar el intercambio peer-to-peer (P2P) de Bitcoin de forma **no custodial** mediante contratos multifirma On-Chain (escrow **2-de-3** P2WSH: cualquier 2 de las 3 claves —comprador, vendedor y bot—), liquidaciones Lightning con hold invoices, y resolución descentralizada de disputas.

---

## 🚀 Características Principales

- **No Custodial / 2-de-3 Escrow (P2WSH):** Las transacciones se bloquean en un script multifirma que requiere **cualesquiera 2 de 3 firmas** (Comprador + Vendedor + Bot). El bot nunca puede mover los fondos por sí solo.
- **Liquidación Lightning (hold invoices):** El vendedor fondea con una HTLC de Lightning y el comprador cobra con una factura BOLT11 o dirección Lightning (LNURL-pay). El pago al comprador es **automático** al liberar el vendedor (o al resolver la disputa); `/claim` ya no es necesario para el cobro. Si la factura falla o expira, el comprador puede actualizarla con `/setaddress` y el bot reintenta el pago automáticamente.
- **Billetera determinista por usuario (BIP39/BIP84):** Al configurar su contraseña, cada usuario recibe **12 palabras** de recuperación. Solo se almacena el mnemónico cifrado junto con el `xpub` y el fingerprint de la cuenta; la llave privada nunca se guarda en texto plano.
- **Derivación determinista del bot (BIP32):** Cada escrow usa una clave única derivada de `BOT_MNEMONIC` con un índice global (`account/0/<i>/0/0`). El descriptor expone solo el xpub hijo de ese escrow (`account/0/<i>`), no el xpub de cuenta, evitando la reutilización de claves entre contrapartes y limitando lo que revela un descriptor filtrado.
- **Firma externa (PSBT):** El usuario puede firmar su retiro por su cuenta, sin que el bot descifre su mnemónico, importando sus 12 palabras y el descriptor del escrow en una billetera compatible con PSBT.
- **Respaldo de Escrow (`/backup`):** Exporta la dirección del escrow y su output descriptor `2-de-3` para poder importar la bóveda multifirma en una billetera externa (Sparrow, BlueWallet, etc.).
- **Canal Público de Órdenes:** Publicación interactiva de ofertas de compra/venta con botones en línea.
- **Monitor On-Chain en Tiempo Real:** Rastreo continuo de confirmaciones en Mempool (configurables con `REQUIRED_CONFIRMATIONS`) para liberar estados automáticamente.
- **Sistema de Disputas con Verificación:** Mediación mediante administradores asignados y códigos de verificación efímeros anti-impersonación.
- **Soporte Multidivisa y Margen Flexible:** Consulta de precios en tiempo real (vía Yadio API) con márgenes configurables. En el asistente puedes elegir un margen rápido o escribir uno personalizado por orden, entre -15% y 15% y con hasta 2 decimales.

---

## 🛠️ Stack Tecnológico

- **Runtime:** Node.js / TypeScript / ESM
- **Framework de Bot:** Telegraf
- **Bitcoin Libs:** `bitcoinjs-lib`, `tiny-secp256k1`, `ecpair`, `bip32`, `bip39`
- **ORM & DB:** Drizzle ORM (Compatible con MySQL)
- **Mempool Explorer & API:** `mempool.space` (Soporte para Mainnet y Testnet4)

---

## 📋 Flujo de Intercambio

```
[ Maker ] -- /buy o /sell --> [ Publicación en Canal ]
                                      │
                                      ▼
[ Taker ] ──────────────> [ Toma y Confirma la Orden ]
                                      │
                                      ▼
            [ On-Chain: escrow 2-de-3 P2WSH ] / [ Lightning: hold invoice ]
                                      │
                                      ▼
[ Vendedor ] ────────────> [ Fondea el escrow o el hold invoice ]
                                      │
                                      ▼
                      [ Se detecta el fondeo (confirmaciones / HTLC) ]
                                      │
                                      ▼
[ Comprador ] ── Pago Fiat ─> [ /fiatsent ]
                                      │
                                      ▼
[ Vendedor ] ── Confirma ───> [ /release ]
                                      │
                    ┌─────────────────┴──────────────────┐
                    ▼                                    ▼
        [ On-Chain: /claim ]                 [ Lightning: pago automático ]
        Firma con contraseña                 El bot liquida el hold y paga
        o externamente (PSBT)                a la factura del comprador
                    │                                    │
                    └─────────────────┬──────────────────┘
                                      ▼
                    [ Fondos acreditados en la billetera del usuario ]
```

---

## ⚡ Liquidación Lightning

Al crear una orden, el maker elige la red: **On-Chain** o **Lightning**.

- El vendedor fondea con un **hold invoice** (HTLC) por el monto + su mitad de la comisión; si el hold se paga, la orden pasa a `ACTIVE`.
- Al confirmar el pago fiat, la orden pasa a `RELEASABLE` (o `REFUNDABLE` si aplica). Al ejecutar `/release`, el bot liquida el hold y **paga automáticamente** al comprador; no hace falta `/claim`.
- Lo mismo ocurre al resolver una disputa a favor del comprador: el pago se envía automáticamente.
- Si la factura del comprador expiró o fue rechazada, puede actualizarla con `/setaddress`. Si la orden ya está `RELEASABLE`, el bot reintenta el pago automáticamente con la nueva factura.
- Si se cancela o expira una orden, el bot cancela el hold y reembolsa los sats al vendedor automáticamente. Si ese reembolso automático falla, el vendedor puede reintentarlo con `/claim` sobre la orden `REFUNDABLE`.
- `/claim` sobre una orden Lightning `RELEASABLE` solo informa que el cobro es automático; no inicia ningún retiro.
- Cancelar o expirar una orden (`WAITING_ESCROW`) cancela el hold invoice abierto.
- Las direcciones Lightning (LNURL-pay) se resuelven a una factura fresca en el momento de pagar.

---

## 🖋️ Firma Externa (Modelo No Custodial)

Además de firmar con su contraseña (el bot descifra el mnemónico en memoria únicamente para co-firmar), el usuario puede firmar el retiro **sin entregar su mnemónico al bot**:

> Este flujo aplica únicamente a órdenes **On-Chain**. En Lightning el pago al comprador es automático y no requiere PSBT.

1. Ejecutar `/claim <ID>` y elegir **“✍️ Firmar externamente”**.
2. El bot genera y envía un archivo `.psbt` que ya incluye su propia firma.
3. Importar las **12 palabras** (obtenidas al configurar `/setpass`) en una billetera compatible con PSBT, como **Sparrow Wallet** o **BlueWallet**.
4. Importar el descriptor del escrow obtenido con `/backup` (solo si la billetera lo solicita para reconocer los fondos).
5. Cargar el `.psbt`, firmarlo y transmitirlo a la red.
6. Presionar **“✅ Ya transmití la transacción”** para que el bot detecte el gasto del escrow en la red y actualice la orden (`EXTERNALLY_COMPLETED` / `EXTERNALLY_REFUNDED`).

> Con este flujo, el bot nunca recibe el PSBT firmado ni vuelve a descifrar el mnemónico del usuario.

---

## ⚙️ Configuración y Variables de Entorno

Crea un archivo `.env` en la raíz del proyecto tomando como referencia las siguientes variables:

```env
# Configuración del Bot de Telegram
BOT_TOKEN="123456789:ABCdefGhIJKlmNoPQRsTUVwxyZ"
PUBLIC_CHANNEL_ID="-1001234567890"
ADMIN_GROUP_ID="-1009876543210"
ADMIN_IDS="12345678,87654321"

# Configuración de Bitcoin & Escrow
# Mnemónico de 12 palabras del bot. De él se derivan las claves de firma
# de cada escrow, por lo que debe resguardarse de forma segura y nunca
# cambiarse mientras existan órdenes activas.
BOT_MNEMONIC="palabra1 palabra2 ... palabra12"
NETWORK="mainnet" # 'mainnet' o 'testnet4'

# Confirmaciones on-chain necesarias para dar por fondeado un escrow (recomendado: 2)
REQUIRED_CONFIRMATIONS=2

BOT_FEE_XPUB=xpubxxxx
# El xpub se usa para derivar direcciones para recibir la fee del bot
# De esta manera aquella billetera se mantiene fuera de línea.

# Base de datos
DATABASE_URL="mysql://user:pass@host:3306/dbname?ssl={\"rejectUnauthorized\":true}"

# Liquidación Lightning (opcional; requeridas si se usa la red Lightning)
LND_CERT=""         # certificado TLS de LND en base64
LND_MACAROON=""     # macaroon de LND en base64
LND_SOCKET=""       # host:puerto de LND (ej. 127.0.0.1:10009)
PREIMAGE_KEY=""     # clave para cifrar las preimágenes de los hold invoices (openssl rand -hex 32)
LIGHTNING_MAX_SATS_AMOUNT=500000  # tope de sats por orden Lightning (0/ausente = sin límite)
MAX_ROUTING_FEE=0.2               # porcentaje sobre el monto pagado que cubre el routing fee del payout (0.2 = 0.2%)
LIGHTNING_MAX_PATHS=16            # fragmentos máximos del pago multiparte (MPP); 1 lo desactiva
LIGHTNING_PAYMENT_TIMEOUT_MS=180000 # tiempo máximo para completar el pago Lightning (3 min)
TELEGRAM_HANDLER_TIMEOUT_MS=240000  # opcional; por defecto LIGHTNING_PAYMENT_TIMEOUT_MS + 60 s
CANCELLED_ORDER_RETENTION_DAYS=14   # opcional; retención de órdenes CANCELLED/EXPIRED sin datos relevantes
```

Las órdenes `CANCELLED` y `EXPIRED` se limpian automáticamente cada hora. Solo se eliminan las que superan `CANCELLED_ORDER_RETENTION_DAYS` y **no** tienen datos financieros ni de trazabilidad: escrow, hold invoice, payout, direcciones, comisiones bloqueadas o disputa. Las cancelaciones y expiraciones con cualquiera de esos datos se conservan indefinidamente.

El bot valida al arrancar que las variables anteriores estén definidas y sale con error si falta alguna. La comisión del bot es fija (**0,6%** para cualquier monto, dividida 50/50 entre ambas contrapartes) y se define con `BOT_FEE_PERCENT` en `src/config/fees.ts`. El mínimo por orden es 100.000 sats on-chain y 1.000 sats Lightning (`ONCHAIN_MIN_SATS` / `MIN_SATS` en `src/utils/price.ts`).

---

## 📦 Instalación y Despliegue

1. **Clonar el repositorio:**
   ```bash
   git clone https://github.com/aBitP2P/bot
   cd bot
   ```

2. **Instalar dependencias:**
   ```bash
   npm install
   ```

3. **Sincronizar base de datos con Drizzle:**
   ```bash
   npx drizzle-kit push
   ```

   > Si actualizas desde una versión basada en WIF, revisa los cambios de esquema:
   > `users` ahora usa `xpub`, `fingerprint` y `encrypted_mnemonic`;
   > `orders` usa `buyer_xpub`, `seller_xpub` y `escrow_index`;
   > y `counters.name` debe ser `VARCHAR(255)` para almacenar las claves de par de usuarios.
   > Las órdenes activas creadas con el esquema anterior deben cerrarse antes del despliegue.

4. **Ejecutar en desarrollo:**
   ```bash
   npm run dev
   ```

5. **Construir y ejecutar en producción:**
   ```bash
   npm run build
   npm run start
   ```

---

## 🤖 Comandos Disponibles

### 👤 Usuarios
| Comando | Descripción |
|---|---|
| `/start` | Mensaje de bienvenida e información inicial. |
| `/setpass` | Configura la contraseña que cifra el mnemónico local y genera las 12 palabras de recuperación. |
| `/setlang` | Cambia de idioma. |
| `/fees` | Revisa cómo están las comisiones para tus órdenes. |
| `/setfee` | Establece la comisión de red que se usará. |
| `/buy` | Inicia el asistente interactivo para crear una oferta de compra. |
| `/sell` | Inicia el asistente interactivo para crear una oferta de venta. |
| `/listorders` | Muestra un listado de las órdenes activas del usuario. |
| `/fiatsent <ID>` | Notifica que se ha enviado el pago en moneda FIAT. |
| `/release <ID>` | El vendedor autoriza la liberación del Escrow tras recibir el pago. |
| `/claim <ID>` | Retira los BTC del escrow en órdenes **On-Chain** firmando con la contraseña o externamente mediante PSBT. En Lightning el cobro es automático; `/claim` solo se usa para reintentar el reembolso del vendedor si falló la cancelación automática. |
| `/setaddress <ID>` | Actualiza la factura/dirección Lightning de cobro del comprador. Si la orden ya está `RELEASABLE`, el bot reintenta el pago automáticamente; si la anterior expiró o fue rechazada, permite reemplazarla. |
| `/backup` | Muestra el descriptor del escrow, su xpub hijo y la ruta de la clave para respaldar/importar la bóveda multifirma. |
| `/cancel <ID>` | Cancela o solicita la cancelación mutua de una orden. |
| `/dispute <ID>` | Abre una disputa formal para que un administrador intervenga. |
| `/exit` | Cancela el asistente de creación de orden o cualquier proceso de escritura (como ingresar contraseña). |

### 🛡️ Administradores
| Comando | Descripción |
|---|---|
| `/takedispute <ID>` | Asigna una orden en disputa al administrador que ejecuta el comando. |
| `/settle <ID>` | Despliega los botones de mediación para resolver la disputa (Comprador / Vendedor / Reembolso). |

---

## 🔒 Consideraciones de Seguridad

- **No almacena claves privadas en texto plano:** El mnemónico de 12 palabras de cada usuario se almacena cifrado en la base de datos usando `AES-256-GCM` derivado con `PBKDF2` (100.000 iteraciones + salt aleatorio). Solo se guardan además el `xpub` y el fingerprint públicos de la cuenta.
- **Firma sin exponer el mnemónico:** En la firma externa, el usuario firma el PSBT en su propia billetera; el bot nunca recibe el mnemónico ni el PSBT firmado, y solo detecta el gasto del escrow vía mempool.
- **Descriptor bajo demanda:** `/backup` solo muestra el descriptor a las partes de la orden. El descriptor contiene únicamente los xpubs hijos (`account/0/<i>`) de ese escrow, no los xpubs de cuenta completos.
- **Protección contra Race Conditions:** Las transiciones de estado utilizan operaciones atómicas de comparación y cambio (Compare-And-Swap / CAS).
- **Protección Anti-Spoofing en Disputas:** El bot asigna un código de verificación único para cada parte que el administrador debe proporcionar antes de solicitar cualquier comprobante fuera de la plataforma.

---
