'use strict';

// Roda antes dos scripts da página, só na janela do YouTube Music.
// O login do Google recusa janelas que mostram sinais de navegador embutido;
// aqui a página vê o mesmo que veria no Google Chrome da mesma versão do motor.
const { contextBridge } = require('electron');

const versao = String((process.versions && process.versions.chrome) || '156.0.0.0');

contextBridge.executeInMainWorld({
  args: [versao],
  func: (versaoCompleta) => {
    const major = versaoCompleta.split('.')[0];
    const marcas = [
      { brand: 'Google Chrome', version: major },
      { brand: 'Chromium', version: major },
      { brand: 'Not:A-Brand', version: '8' },
    ];
    const completas = [
      { brand: 'Google Chrome', version: versaoCompleta },
      { brand: 'Chromium', version: versaoCompleta },
      { brand: 'Not:A-Brand', version: '8.0.0.0' },
    ];

    const uad = navigator.userAgentData;
    if (uad) {
      const proto = Object.getPrototypeOf(uad);
      const original = proto.getHighEntropyValues;
      Object.defineProperty(proto, 'brands', { get: () => marcas, configurable: true });
      Object.defineProperty(proto, 'getHighEntropyValues', {
        value: function getHighEntropyValues(dicas) {
          return original.call(this, dicas).then((valores) => {
            valores.brands = marcas;
            if (valores.fullVersionList) valores.fullVersionList = completas;
            return valores;
          });
        },
        configurable: true,
        writable: true,
      });
    }

    if (typeof Notification !== 'undefined') {
      Object.defineProperty(Notification, 'permission', { get: () => 'default', configurable: true });
    }

    const inicio = Date.now() / 1000;
    const chrome = window.chrome || {};
    chrome.app = {
      isInstalled: false,
      InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' },
      RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' },
      getDetails() { return null; },
      getIsInstalled() { return false; },
      runningState() { return 'cannot_run'; },
    };
    chrome.csi = function csi() {
      return { onloadT: Date.now(), pageT: performance.now(), startE: Date.now() - performance.now(), tran: 15 };
    };
    chrome.loadTimes = function loadTimes() {
      return {
        commitLoadTime: inicio,
        connectionInfo: 'h2',
        finishDocumentLoadTime: inicio,
        finishLoadTime: inicio,
        firstPaintAfterLoadTime: 0,
        firstPaintTime: inicio,
        navigationType: 'Other',
        npnNegotiatedProtocol: 'h2',
        requestTime: inicio,
        startLoadTime: inicio,
        wasAlternateProtocolAvailable: false,
        wasFetchedViaSpdy: true,
        wasNpnNegotiated: true,
      };
    };
    if (!chrome.runtime) {
      chrome.runtime = {
        OnInstalledReason: {},
        OnRestartRequiredReason: {},
        PlatformArch: {},
        PlatformOs: {},
        RequestUpdateCheckStatus: {},
        connect() {},
        sendMessage() {},
      };
    }
    window.chrome = chrome;
  },
});
