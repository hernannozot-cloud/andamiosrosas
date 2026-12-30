<?php
// Servidor MCP público y de solo lectura (Streamable HTTP, sin sesión): catálogo, cobertura y estimado de renta.
// No guarda ni envía datos. Las herramientas se describen en agent-tools.json; las tarifas salen de logic.js
// y los precios de accesorios de index.html, para que siempre coincidan con el cotizador del sitio.
declare(strict_types=1);

const WHATSAPP = '525539481162';
const VERSIONES = ['2025-11-25', '2025-06-18', '2025-03-26'];
const VERSION_BASE = '2025-06-18';
const CONTACTO = ['whatsapp' => '+52 55 3948 1162', 'correo' => 'ventas@andamiosrosas.com', 'sitio' => 'https://www.andamiosrosas.com/'];
const OPCIONES_JSON = JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES;

// Zonas con entrega sin costo, como en la sección "Zonas de cobertura" de index.html.
const ZONAS_TOLUCA = ['toluca', 'metepec', 'zinacantepec', 'lerma', 'san mateo atenco', 'tenango'];
const ZONAS_ENSENADA = ['ensenada', 'el sauzal'];
// Nombres que existen en muchas ciudades: solo cuentan si el texto también menciona Baja California.
const COLONIAS_ENSENADA = ['valle verde', 'valle dorado', 'chapultepec'];
// Mínimo de días por zona, como ZONAS_MINIMO_EXTENDIDO en script.js.
const ZONAS_MINIMO = ['valle de bravo' => 7, 'ixtapan de la sal' => 7];

// IVA que se suma a las tarifas; igual que IVA_PCT en logic.js.
const IVA_PCT = 16;

class ErrorDeUso extends Exception {}

function normalizar(string $s): string {
    $s = strtr(mb_strtolower($s, 'UTF-8'), ['á' => 'a', 'é' => 'e', 'í' => 'i', 'ó' => 'o', 'ú' => 'u', 'ü' => 'u', 'ñ' => 'n']);
    return trim((string) preg_replace('/[^a-z0-9]+/', ' ', $s));
}

function menciona(string $texto, array $nombres): bool {
    foreach ($nombres as $n) {
        if (preg_match('/\b' . $n . '\b/', $texto)) return true;
    }
    return false;
}

function cobertura(string $zona): array {
    $t = normalizar($zona);
    $minimo = 1;
    foreach (ZONAS_MINIMO as $nombre => $dias) {
        if (menciona($t, [$nombre])) $minimo = $dias;
    }
    $bc = menciona($t, ['ensenada', 'baja california', 'b c', 'bc']);
    $otraCiudad = menciona($t, ['cdmx', 'ciudad de mexico', 'df', 'tijuana', 'mexicali', 'tecate', 'rosarito']);

    if ($minimo > 1) {
        $estado = 'con_costo';
        $nota = "Por la distancia, la renta mínima en esta zona es de {$minimo} días y el transporte tiene costo. Se cotiza por WhatsApp.";
    } elseif (menciona($t, ['valle de guadalupe'])) {
        $estado = 'con_costo';
        $nota = 'Sí hay servicio. El traslado, el armado y la recolección tienen costo, que se cotiza por WhatsApp.';
    } elseif (!$otraCiudad && (menciona($t, ZONAS_ENSENADA) || ($bc && menciona($t, COLONIAS_ENSENADA)) || (!$bc && menciona($t, ZONAS_TOLUCA)))) {
        $estado = 'sin_costo';
        $nota = 'Zona de servicio con entrega e instalación sin costo. La dirección exacta se confirma al cotizar.';
    } else {
        $estado = 'por_confirmar';
        $nota = 'Zona por confirmar. Pregunta por WhatsApp si hay servicio y cuánto cuesta el traslado.';
    }
    return ['zona' => $zona, 'entrega' => $estado, 'dias_minimos' => $minimo, 'nota' => $nota];
}

function tarifas(): array {
    $js = (string) @file_get_contents(__DIR__ . '/logic.js');
    if (!preg_match('/TARIFAS_ANDAMIO\s*=\s*(\[.*?\n\s*\]);/s', $js, $m)) throw new RuntimeException('tarifas');
    $json = preg_replace(['/\/\/[^\n]*/', '/,\s*\]\s*$/'], ['', ']'], $m[1]);
    $tabla = json_decode((string) $json, true);
    if (!is_array($tabla) || !isset($tabla[0][0])) throw new RuntimeException('tarifas');
    return $tabla;
}

function preciosAccesorios(): array {
    $html = (string) @file_get_contents(__DIR__ . '/index.html');
    preg_match_all('/data-tipo="([^"]+)"\s+data-precio="([\d.]+)"/', $html, $m);
    if (!$m[1]) throw new RuntimeException('accesorios');
    return array_combine($m[1], array_map('floatval', $m[2]));
}

function entero(array $a, string $campo, int $min, int $max, ?int $defecto = null): int {
    $v = $a[$campo] ?? $defecto;
    if (is_float($v) && floor($v) === $v) $v = (int) $v;
    if (!is_int($v) || $v < $min || $v > $max) throw new ErrorDeUso("'{$campo}' debe ser un número entero entre {$min} y {$max}.");
    return $v;
}

function textoZona(array $a): string {
    $z = $a['zona'] ?? null;
    $z = is_string($z) ? trim((string) preg_replace('/\s+/u', ' ', $z)) : '';
    if (mb_strlen($z) < 3 || mb_strlen($z) > 200) throw new ErrorDeUso("'zona' debe tener entre 3 y 200 caracteres.");
    return $z;
}

function pesos(float $n): string {
    return '$' . number_format($n, 2) . ' MXN';
}

function estimar(array $a): array {
    $plegables = entero($a, 'andamios_plegables', 0, 100, 0);
    $estandar = entero($a, 'andamios_estandar', 0, 100, 0);
    $dias = entero($a, 'dias', 1, 365);
    $zona = textoZona($a);
    $cantidad = $plegables + $estandar;
    if ($cantidad < 1) throw new ErrorDeUso('Indica al menos un andamio plegable o estándar.');
    $cob = cobertura($zona);
    if ($dias < $cob['dias_minimos']) throw new ErrorDeUso("En esta zona la renta mínima es de {$cob['dias_minimos']} días.");

    $tabla = tarifas();
    $fila = $tabla[min($cantidad, count($tabla)) - 1];
    $porDia = $fila[min($dias, count($fila)) - 1];
    $subtotal = $porDia * $cantidad * $dias;

    $lineas = ['Hola, quiero cotizar una renta de andamios:'];
    if ($plegables) $lineas[] = "• Andamio Plegable: {$plegables}";
    if ($estandar) $lineas[] = "• Andamio Estándar: {$estandar}";

    $accesorios = [];
    $lista = $a['accesorios'] ?? [];
    if (!is_array($lista) || count($lista) > 5) throw new ErrorDeUso("'accesorios' debe ser una lista de hasta 5 elementos.");
    $precios = $lista ? preciosAccesorios() : [];
    foreach ($lista as $item) {
        $nombre = is_array($item) ? ($item['nombre'] ?? null) : null;
        if (!is_string($nombre) || !isset($precios[$nombre])) throw new ErrorDeUso('Accesorio no válido. Opciones: ' . implode(', ', array_keys($precios)) . '.');
        $n = entero($item, 'cantidad', 1, 100);
        $importe = $precios[$nombre] * $n * $dias;
        $subtotal += $importe;
        $accesorios[] = ['nombre' => $nombre, 'cantidad' => $n, 'precio_por_dia' => $precios[$nombre], 'subtotal' => $importe];
        $lineas[] = "• {$nombre}: {$n}";
    }

    $iva = round($subtotal * IVA_PCT / 100, 2);
    $total = round($subtotal + $iva, 2);
    array_push($lineas, "• Días de renta: {$dias}", "• Dirección: {$zona}", '• Subtotal: ' . pesos((float) $subtotal), '• IVA (' . IVA_PCT . '%): ' . pesos($iva), '• Total estimado con IVA: ' . pesos($total), '• Origen: Asistente de IA');
    return [
        'subtotal' => $subtotal,
        'iva' => $iva,
        'iva_porcentaje' => IVA_PCT,
        'total_estimado' => $total,
        'moneda' => 'MXN',
        'precio_por_andamio_por_dia' => $porDia,
        'andamios' => ['plegables' => $plegables, 'estandar' => $estandar],
        'dias' => $dias,
        'accesorios' => $accesorios,
        'entrega' => $cob,
        'nota' => 'total_estimado incluye IVA. Los precios por día y los subtotales van sin IVA. No incluye el transporte, si aplica. Andamios Rosas confirma el precio final y la disponibilidad.',
        'enlace_whatsapp' => 'https://wa.me/' . WHATSAPP . '?text=' . rawurlencode(implode("\n", $lineas)),
    ];
}

function catalogo(): array {
    return [
        'andamios' => [
            ['nombre' => 'Andamio Plegable', 'uso' => 'Casas, establecimientos pequeños, banquetas y áreas angostas donde el andamio debe ser compacto.', 'incluye' => '2 plataformas de trabajo'],
            ['nombre' => 'Andamio Estándar', 'uso' => 'Construcción y proyectos que necesitan margen de maniobra, accesibilidad y área de trabajo.', 'incluye' => '2 plataformas de trabajo'],
        ],
        'accesorios' => [
            ['nombre' => 'Llantas (juego de 4)', 'uso' => 'Mover el andamio dentro de la obra; giratorias y con freno.'],
            ['nombre' => 'Niveladores (juego de 4)', 'uso' => 'Superficies irregulares o desniveladas.'],
            ['nombre' => 'Escalera para Andamio Plegable', 'uso' => 'Ascenso y descenso dentro del andamio.'],
            ['nombre' => 'Escalera para Andamio Estándar', 'uso' => 'Ascenso y descenso dentro del andamio.'],
            ['nombre' => 'Charola de Trabajo', 'uso' => 'Tener a la mano herramientas, pintura y brochas.'],
        ],
        'notas' => ['Acero galvanizado.', 'Son modulares: se pueden apilar 2, 3 o más para ganar altura.', 'Renta desde 1 día, por semanas o por meses.'],
        'contacto' => CONTACTO,
    ];
}

function llamar(string $nombre, array $args): ?array {
    if ($nombre === 'consultar_catalogo') return catalogo();
    if ($nombre === 'consultar_cobertura') return cobertura(textoZona($args)) + ['contacto' => CONTACTO];
    if ($nombre === 'estimar_renta') return estimar($args);
    return null;
}

/** Atiende un mensaje JSON-RPC. Regresa [código HTTP, cuerpo o null]. */
function atender(string $crudo): array {
    $m = json_decode($crudo, true);
    $fallo = fn($id, int $codigo, string $texto) => ['jsonrpc' => '2.0', 'id' => $id, 'error' => ['code' => $codigo, 'message' => $texto]];
    if ($m === null && trim($crudo) !== 'null') return [400, $fallo(null, -32700, 'Parse error')];
    if (!is_array($m) || ($m['jsonrpc'] ?? null) !== '2.0') return [400, $fallo(null, -32600, 'Invalid Request')];
    if (!isset($m['method']) || !array_key_exists('id', $m)) return [202, null]; // notificación o respuesta del cliente
    $id = $m['id'];
    if (!is_string($m['method']) || !(is_int($id) || is_string($id))) return [400, $fallo(null, -32600, 'Invalid Request')];
    $p = is_array($m['params'] ?? null) ? $m['params'] : [];
    $bien = fn($resultado) => [200, ['jsonrpc' => '2.0', 'id' => $id, 'result' => $resultado]];

    switch ($m['method']) {
        case 'initialize':
            $v = $p['protocolVersion'] ?? null;
            return $bien([
                'protocolVersion' => in_array($v, VERSIONES, true) ? $v : VERSION_BASE,
                'capabilities' => ['tools' => new stdClass()],
                'serverInfo' => ['name' => 'andamios-rosas', 'title' => 'Andamios Rosas', 'version' => '1.0.0'],
                'instructions' => 'Renta de andamios en el Valle de Toluca y en Ensenada, México. Los montos son estimados. Nada se reserva ni se envía desde aquí: comparte el enlace de WhatsApp para que la persona mande su solicitud.',
            ]);
        case 'ping':
            return $bien(new stdClass());
        case 'tools/list':
            $def = json_decode((string) @file_get_contents(__DIR__ . '/agent-tools.json')); // objetos, para conservar {}
            if (!isset($def->tools)) return [200, $fallo($id, -32603, 'Internal error')];
            return $bien(['tools' => $def->tools]);
        case 'tools/call':
            $nombre = $p['name'] ?? null;
            $args = $p['arguments'] ?? [];
            if (!is_string($nombre) || !is_array($args)) return [200, $fallo($id, -32602, 'Invalid params')];
            try {
                $r = llamar($nombre, $args);
            } catch (ErrorDeUso $e) {
                return $bien(['content' => [['type' => 'text', 'text' => $e->getMessage()]], 'isError' => true]);
            } catch (Throwable $e) {
                return $bien(['content' => [['type' => 'text', 'text' => 'No se pudo calcular. Cotiza por WhatsApp: ' . CONTACTO['whatsapp']]], 'isError' => true]);
            }
            if ($r === null) return [200, $fallo($id, -32602, 'Unknown tool')];
            return $bien(['content' => [['type' => 'text', 'text' => json_encode($r, OPCIONES_JSON)]], 'structuredContent' => $r, 'isError' => false]);
    }
    return [200, $fallo($id, -32601, 'Method not found')];
}

header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id');
header('Cache-Control: no-store');

$metodo = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($metodo === 'OPTIONS') { http_response_code(204); exit; }
if ($metodo !== 'POST') { http_response_code(405); header('Allow: POST, OPTIONS'); exit; }

$crudo = (string) file_get_contents('php://input', false, null, 0, 20001);
if (strlen($crudo) > 20000) { http_response_code(413); exit; }
[$codigo, $cuerpo] = atender($crudo);
http_response_code($codigo);
if ($cuerpo !== null) {
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($cuerpo, OPCIONES_JSON);
}
