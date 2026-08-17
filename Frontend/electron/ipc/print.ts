import { ipcMain, BrowserWindow, shell, app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { logError } from '../utils/errorLogger';
import { getSettings } from './settings';

/**
 * Web-prefs for every print / preview BrowserWindow.
 *
 * SECURITY:
 *  - `nodeIntegration: false` — these windows never need Node APIs
 *  - `contextIsolation: true`  — keeps the renderer's main world isolated
 *  - `sandbox: true`            — sandbox the renderer
 *  - `javascript: true`         — the invoice HTML may include <script> blocks for layout
 */
const PRINT_WEB_PREFS: Electron.WebPreferences = {
    nodeIntegration: false,
    contextIsolation: true,
    sandbox: true,
    javascript: true,
};

export function registerPrintHandlers() {

    ipcMain.handle('print-invoice', async (_event, htmlContent: string, paperConfig?: { paperSize?: string; paperOrientation?: string }) => {
        try {
            const printWindow = new BrowserWindow({
                show: false,
                width: 1200,
                height: 800,
                webPreferences: PRINT_WEB_PREFS,
            });

            await printWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(htmlContent)}`);
            await new Promise(resolve => setTimeout(resolve, 500));

            const isA5 = paperConfig?.paperSize === 'A5';
            const isLandscape = paperConfig?.paperOrientation === 'landscape';
            const pageSize = isA5 
                ? (isLandscape ? { width: 210000, height: 148000 } : { width: 148000, height: 210000 })
                : (isLandscape ? { width: 297000, height: 210000 } : { width: 210000, height: 297000 });

            // Launch Windows Print Dialog directly from Electron (without opening Chrome)
            await new Promise<void>((resolve, reject) => {
                printWindow.webContents.print({
                    silent: false,
                    printBackground: true,
                    color: true,
                    pageSize,
                    margins: { marginType: 'printableArea' }
                }, (success: boolean, failureReason: string) => {
                    printWindow.close();
                    if (success) return resolve();
                    return reject(new Error(failureReason || 'Print cancelled or failed'));
                });
            });

            return { success: true, saved: false };
        } catch (error: any) {
            logError('Print invoice', error);
            return {
                success: false,
                error: error.message
            };
        }
    });

    ipcMain.handle('print-invoice-and-preview', async (_event, htmlContent: string, paperConfig?: { paperSize?: string; paperOrientation?: string }) => {
        try {
            const printWindow = new BrowserWindow({
                show: false,
                width: 1200,
                height: 800,
                webPreferences: PRINT_WEB_PREFS,
            });

            await printWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(htmlContent)}`);
            await new Promise(resolve => setTimeout(resolve, 500));

            const isA5 = paperConfig?.paperSize === 'A5';
            const isLandscape = paperConfig?.paperOrientation === 'landscape';
            const pageSize = isA5 
                ? (isLandscape ? { width: 210000, height: 148000 } : { width: 148000, height: 210000 })
                : (isLandscape ? { width: 297000, height: 210000 } : { width: 210000, height: 297000 });

            return new Promise((resolve, reject) => {
                printWindow.webContents.print({
                    silent: false,
                    printBackground: true,
                    color: true,
                    pageSize,
                    margins: { marginType: 'printableArea' }
                }, (success: boolean, failureReason: string) => {
                    printWindow.close();
                    if (success) {
                        resolve({ success: true });
                    } else {
                        reject({ success: false, error: failureReason });
                    }
                });
            });
        } catch (error) {
            return { success: false, error: String(error) };
        }
    });

    ipcMain.handle('print-invoice-save-and-preview', async (_event, htmlContent: string, invoiceData: any, paperConfig?: { paperSize?: string; paperOrientation?: string }) => {
        try {
            const printWindow = new BrowserWindow({
                show: false,
                width: 1200,
                height: 800,
                webPreferences: PRINT_WEB_PREFS,
            });

            await printWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(htmlContent)}`);
            await new Promise(resolve => setTimeout(resolve, 500));

            const isA5 = paperConfig?.paperSize === 'A5';
            const isLandscape = paperConfig?.paperOrientation === 'landscape';
            const pageSize = isA5 
                ? (isLandscape ? { width: 210000, height: 148000 } : { width: 148000, height: 210000 })
                : (isLandscape ? { width: 297000, height: 210000 } : { width: 210000, height: 297000 });

            // 1) Auto-save PDF in background if enabled
            let saved = false;
            let savedPath: string | undefined;
            try {
                const settings = getSettings();
                if (settings.autoSaveInvoicePdf) {
                    const saveDir = settings.invoiceSaveLocation || path.join(app.getPath('downloads'), 'Invoices');
                    fs.mkdirSync(saveDir, { recursive: true });

                    const rawNumber = String(invoiceData?.invoiceNumber ?? '').replace(/\D/g, '') || '0000';
                    const rawDate = String(invoiceData?.date ?? '').slice(0, 10) || new Date().toISOString().slice(0, 10);
                    const fileName = `Invoice_${rawNumber}_${rawDate}.pdf`;
                    savedPath = path.join(saveDir, fileName);

                    const pdfBuffer = await printWindow.webContents.printToPDF({
                        printBackground: true,
                        preferCSSPageSize: true,
                        pageSize: isA5 ? 'A5' : 'A4',
                        landscape: isLandscape,
                    });
                    fs.writeFileSync(savedPath, pdfBuffer);
                    saved = true;
                }
            } catch (e) {
                logError('Auto-save invoice PDF', e);
            }

            // 2) Launch Windows Print Window directly (without opening Chrome)
            await new Promise<void>((resolve, reject) => {
                printWindow.webContents.print({
                    silent: false,
                    printBackground: true,
                    color: true,
                    pageSize,
                    margins: { marginType: 'printableArea' }
                }, (success: boolean, failureReason: string) => {
                    printWindow.close();
                    if (success) return resolve();
                    return reject(new Error(failureReason || 'Print cancelled or failed'));
                });
            });

            return { success: true, saved, savedPath };
        } catch (error: any) {
            logError('Print and save invoice', error);
            return { success: false, saved: false, error: error.message };
        }
    });

    ipcMain.handle('preview-only', async (_event, htmlContent: string, paperConfig?: { paperSize?: string; paperOrientation?: string }) => {
        try {
            const printWindow = new BrowserWindow({
                show: false,
                width: 1200,
                height: 800,
                webPreferences: PRINT_WEB_PREFS,
            });

            await printWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(htmlContent)}`);
            await new Promise(resolve => setTimeout(resolve, 500));

            // Set page size for PDF generation
            const isA5 = paperConfig?.paperSize === 'A5';
            const isLandscape = paperConfig?.paperOrientation === 'landscape';
            const pageSize = isA5 ? 'A5' : 'A4';

            const pdfBuffer = await printWindow.webContents.printToPDF({
                printBackground: true,
                preferCSSPageSize: true,
                pageSize: pageSize,
                landscape: isLandscape,
            });

            const tempFilePath = path.join(os.tmpdir(), `Invoice_Preview_${Date.now()}.pdf`);
            fs.writeFileSync(tempFilePath, pdfBuffer);

            printWindow.close();

            // Open PDF with default system viewer for explicit "Preview PDF" action
            await shell.openPath(tempFilePath);

            return { success: true };
        } catch (error: any) {
            logError('Preview only', error);
            return { success: false, error: error.message };
        }
    });
}
