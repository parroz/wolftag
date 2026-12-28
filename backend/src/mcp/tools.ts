// Shared WolfTag MCP tool definitions.
//
// Both transports — stdio (`server.ts`) and Streamable HTTP (`httpServer.ts`) —
// build their MCP server from here, so the tool surface is defined once.
//
// The tools run IN-PROCESS: they call the same repositories, services and
// SQLite singleton the Express backend uses. No duplicated logic, one source
// of truth.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import fs from "node:fs";

import {
  createBatchIfMissing,
  getBatchById,
  listBatches,
} from "../modules/batches/batchRepository.js";
import { importCsvToBatch } from "../modules/import/csvImportService.js";
import { getProductById, searchProducts } from "../modules/products/productRepository.js";
import {
  getSettings,
  updateSettings,
  type PrinterSettings,
} from "../modules/settings/settingsRepository.js";
import { createPrintService } from "../modules/print/printServiceFactory.js";

// Result helpers ─────────────────────────────────────────────────────────────

function ok(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}

function fail(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true as const,
  };
}

/** Registers all WolfTag tools on an McpServer instance. */
export function registerWolftagTools(server: McpServer): void {
  // ── Batches ──────────────────────────────────────────────────────────────────

  server.registerTool(
    "list_batches",
    {
      title: "Listar lotes",
      description:
        "Lista todos os lotes (promoções) existentes, do mais recente para o mais antigo. Devolve id, nome e data de criação de cada lote.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => ok({ items: listBatches() }),
  );

  server.registerTool(
    "create_batch",
    {
      title: "Criar lote",
      description:
        "Cria um lote com o nome indicado. É idempotente: se já existir um lote com esse nome, devolve o existente em vez de criar um duplicado.",
      inputSchema: {
        name: z.string().min(1).describe("Nome do lote (ex.: nome do ficheiro de promoção)."),
      },
    },
    async ({ name }) => {
      try {
        return ok(createBatchIfMissing(name));
      } catch (error) {
        return fail(`Não foi possível criar o lote: ${String(error)}`);
      }
    },
  );

  // ── Import ───────────────────────────────────────────────────────────────────

  server.registerTool(
    "import_csv",
    {
      title: "Importar CSV para um lote",
      description:
        "Importa um CSV de promoções para um lote (upsert por (lote, EAN); re-importar o mesmo ficheiro atualiza preços sem duplicar). " +
        "Indica o lote por `batchId` OU por `batchName` (criado se não existir). " +
        "Fornece o conteúdo por `csv` (texto) OU `filePath` (caminho local a ler). " +
        "Colunas esperadas: Referencia, Designacao, Cor, Tam, EAN, PVP, Perc, PPromo (EAN opcional).",
      inputSchema: {
        batchId: z.coerce.number().int().positive().optional().describe("ID do lote de destino."),
        batchName: z
          .string()
          .min(1)
          .optional()
          .describe("Nome do lote de destino; criado se não existir. Alternativa a batchId."),
        csv: z.string().optional().describe("Conteúdo CSV em texto."),
        filePath: z
          .string()
          .optional()
          .describe("Caminho de um ficheiro CSV local a ler (alternativa a csv)."),
      },
      annotations: { readOnlyHint: false },
    },
    async ({ batchId, batchName, csv, filePath }) => {
      // Resolve target batch.
      let batch = batchId ? getBatchById(batchId) : undefined;
      if (batchId && !batch) {
        return fail(`Lote ${batchId} não encontrado.`);
      }
      if (!batch) {
        if (!batchName) {
          return fail("Indica batchId (existente) ou batchName.");
        }
        try {
          batch = createBatchIfMissing(batchName);
        } catch (error) {
          return fail(`Não foi possível criar/obter o lote: ${String(error)}`);
        }
      }

      // Resolve CSV content.
      let content = csv;
      if (!content && filePath) {
        try {
          content = fs.readFileSync(filePath, "utf-8");
        } catch (error) {
          return fail(`Não foi possível ler o ficheiro ${filePath}: ${String(error)}`);
        }
      }
      if (!content) {
        return fail("Fornece o CSV em `csv` (texto) ou `filePath` (caminho local).");
      }

      try {
        const summary = importCsvToBatch(batch.id, content);
        return ok({ batch, summary });
      } catch (error) {
        return fail(`Erro ao importar CSV: ${String(error)}`);
      }
    },
  );

  // ── Products ─────────────────────────────────────────────────────────────────

  server.registerTool(
    "search_products",
    {
      title: "Pesquisar produtos",
      description:
        "Pesquisa produtos num lote por EAN (código de barras), referência ou descrição. " +
        "Devolve até 50 resultados ordenados por relevância (correspondência exata primeiro). " +
        "Query vazia devolve lista vazia.",
      inputSchema: {
        batchId: z.coerce.number().int().positive().describe("ID do lote onde pesquisar."),
        query: z.string().describe("EAN, referência ou texto da descrição."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ batchId, query }) => ok({ items: searchProducts(batchId, query.trim()) }),
  );

  server.registerTool(
    "get_product",
    {
      title: "Detalhes do produto",
      description: "Devolve os dados completos de um produto pelo seu ID, incluindo preços e desconto.",
      inputSchema: {
        productId: z.coerce.number().int().positive().describe("ID do produto."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ productId }) => {
      const product = getProductById(productId);
      if (!product) return fail(`Produto ${productId} não encontrado.`);
      return ok(product);
    },
  );

  // ── Print ────────────────────────────────────────────────────────────────────

  server.registerTool(
    "print_tag",
    {
      title: "Imprimir etiqueta",
      description:
        "Imprime a etiqueta de preço de um produto na impressora Brother configurada. " +
        "EFEITO FÍSICO REAL: envia o trabalho para a impressora (exceto em modo 'mock'). " +
        "Usa as definições atuais (ver get_settings). Em modo 'brother-raster', uma falha da " +
        "impressora faz fallback para impressão simulada (fallbackTriggered=true no resultado).",
      inputSchema: {
        productId: z.coerce.number().int().positive().describe("ID do produto a imprimir."),
        quantity: z.coerce
          .number()
          .int()
          .min(1)
          .max(99)
          .default(1)
          .describe("Número de cópias (1–99)."),
      },
      annotations: { readOnlyHint: false, idempotentHint: false },
    },
    async ({ productId, quantity }) => {
      const product = getProductById(productId);
      if (!product) return fail(`Produto ${productId} não encontrado.`);
      try {
        const printService = createPrintService(getSettings());
        const result = await printService.printTag({ product, copies: quantity });
        return ok(result);
      } catch (error) {
        return fail(`Erro ao imprimir: ${String(error)}`);
      }
    },
  );

  // ── Settings ─────────────────────────────────────────────────────────────────

  server.registerTool(
    "get_settings",
    {
      title: "Ver definições da impressora",
      description:
        "Devolve as definições atuais: modo de impressão (mock/brother-raster/system-driver), IP e porta da impressora, modelo e largura da fita (mm).",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => ok(getSettings()),
  );

  server.registerTool(
    "update_settings",
    {
      title: "Alterar definições da impressora",
      description:
        "Atualiza uma ou mais definições da impressora. Só os campos fornecidos são alterados. Devolve as definições resultantes.",
      inputSchema: {
        print_mode: z
          .enum(["mock", "brother-raster", "system-driver"])
          .optional()
          .describe("Modo de impressão."),
        printer_ip: z.string().min(1).optional().describe("IP da impressora na LAN."),
        printer_port: z.coerce.number().int().min(1).max(65535).optional().describe("Porta TCP (normalmente 9100)."),
        printer_model: z.string().min(1).optional().describe("Modelo da impressora (ex.: PT-P750W)."),
        label_width_mm: z
          .union([z.literal(12), z.literal(24)])
          .optional()
          .describe("Largura da fita em mm (12 ou 24)."),
      },
      annotations: { readOnlyHint: false },
    },
    async (patch) => {
      try {
        // Drop undefined keys so updateSettings only overlays provided fields.
        const clean = Object.fromEntries(
          Object.entries(patch).filter(([, v]) => v !== undefined),
        ) as Partial<PrinterSettings>;
        return ok(updateSettings(clean));
      } catch (error) {
        return fail(`Erro ao guardar definições: ${String(error)}`);
      }
    },
  );
}

/** Builds a fully-configured WolfTag MCP server (tools registered). */
export function createWolftagMcpServer(): McpServer {
  const server = new McpServer({ name: "wolftag", version: "1.0.0" });
  registerWolftagTools(server);
  return server;
}
