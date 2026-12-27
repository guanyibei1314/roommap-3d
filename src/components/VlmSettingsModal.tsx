import { validLensHeight } from '../engine/panGeometry';
import {Appearance} from './Experience';
import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  Cloud,
  Download,
  Globe,
  KeyRound,
  ScrollText,
  ShieldCheck,
  Sliders,
  Trash2,
  X,
} from 'lucide-react';
import { clearLog, formatLog, readLog } from '../engine/log';
import { feedback } from '../experience';
import type { ScanSettings } from '../types';

function saveLogFile() {
  const url = URL.createObjectURL(new Blob([formatLog()], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `roommap-log-${new Date().toISOString().slice(0, 19).replace(/:/g, '')}.txt`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function LogSection() {
  const [count, setCount] = useState(() => readLog().length);
  const problems = readLog().filter((e) => e.level !== 'info').length;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(formatLog());
      feedback('日志已复制');
    } catch {
      feedback('无法复制，请改用导出', 'error');
    }
  };
  return (
    <div className="settings-section">
      <div className="sec-title">
        <ScrollText size={15} /> 诊断日志：{count} 条{problems > 0 && `，其中 ${problems} 条异常`}
      </div>
      <p className="hint">记录扫描、识别耗时和出错原因，只存在本机，不含画面和密钥。遇到问题时可导出反馈。</p>
      <div className="log-actions">
        <button type="button" className="btn-secondary" disabled={!count} onClick={saveLogFile}>
          <Download size={14} /> 导出
        </button>
        <button type="button" className="btn-secondary" disabled={!count} onClick={copy}>
          <ClipboardCopy size={14} /> 复制
        </button>
        <button
          type="button"
          className="btn-ghost"
          disabled={!count}
          onClick={() => {
            clearLog();
            setCount(0);
          }}
        >
          <Trash2 size={14} /> 清空
        </button>
      </div>
    </div>
  );
}

interface VlmSettingsModalProps {
  open: boolean;
  onClose: () => void;
  settings: ScanSettings;
  onChange: (next: ScanSettings) => void;
}

export const VlmSettingsModal: React.FC<VlmSettingsModalProps> = ({
  open,
  onClose,
  settings,
  onChange,
}) => {
  const isCustomProvider = settings.vlm.provider !== 'builtin';
  const [advancedOpen, setAdvancedOpen] = useState(isCustomProvider);

  const [lens,setLens]=useState(validLensHeight(settings.lensHeightMm)?String(settings.lensHeightMm):'');
  if (!open) return null;

  const updateVlm = (patch: Partial<ScanSettings['vlm']>) => {
    onChange({
      ...settings,
      vlm: { ...settings.vlm, ...patch },
    });
  };

  const selectBuiltin = () => {
    updateVlm({
      enabled: true,
      provider: 'builtin',
      apiKey: '',
      baseUrl: '',
      model: '',
    });
  };

  const selectCustom = (provider: 'gemini' | 'openai') => {
    setAdvancedOpen(true);
    if (provider === 'gemini') {
      updateVlm({
        enabled: true,
        provider: 'gemini',
        model: settings.vlm.provider === 'gemini' && settings.vlm.model ? settings.vlm.model : 'gemini-2.5-flash',
        baseUrl: '',
      });
    } else {
      updateVlm({
        enabled: true,
        provider: 'openai',
        model: settings.vlm.provider === 'openai' && settings.vlm.model ? settings.vlm.model : 'gpt-4o-mini',
        baseUrl:
          settings.vlm.provider === 'openai' && settings.vlm.baseUrl
            ? settings.vlm.baseUrl
            : 'https://api.openai.com/v1',
      });
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="界面与扫描设置" className="modal-card settings-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h2>界面与扫描设置</h2>
            <p className="modal-sub">更改即时生效，偏好保存在当前浏览器。</p>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        {/* CLOUD VISION RECOGNITION */}
        <Appearance/>
        <div className="settings-section">
          <div className="sec-title-row">
            <div className="sec-title">
              <Cloud size={15} /> 云端视觉物体识别
            </div>
            <label className="switch">
              <input
                type="checkbox" aria-label="云端视觉物体识别"
                checked={settings.vlm.enabled}
                onChange={(e) => updateVlm({ enabled: e.target.checked })}
              />
              <span>{settings.vlm.enabled ? '已开启' : '已关闭'}</span>
            </label>
          </div>

          <p className="hint">默认开启，扫描时会将选中画面发送到识别服务。关闭后画面只在本机处理，能认出的家具较少。</p>
          {settings.vlm.enabled && (
            <div className="vlm-fields">
              {/* Built-in default option card */}
              <div
                className={`vlm-mode-card ${settings.vlm.provider === 'builtin' ? 'active' : ''}`}
                onClick={selectBuiltin}
              >
                <div className="vlm-mode-top">
                  <div className="vlm-mode-title">
                    <span className={`radio-dot ${settings.vlm.provider === 'builtin' ? 'checked' : ''}`} />
                    <strong>内置云端视觉模型（已默认接入，免配置）</strong>
                  </div>
                  <span className="ready-badge">
                    <ShieldCheck size={12} /> 已就绪 · 免费内置
                  </span>
                </div>
                <p className="hint">
                  实时扫房与视频建图会自动识别床、书桌、显示器、衣柜、椅子等家具并标注精准中文名称，无需填写任何 API Key。
                </p>
              </div>

              {/* Optional custom provider collapsible */}
              <div className={`vlm-advanced-box ${isCustomProvider ? 'active' : ''}`}>
                <button
                  type="button"
                  className="vlm-advanced-toggle"
                  onClick={() => setAdvancedOpen((v) => !v)}
                >
                  <span className="vlm-adv-label">
                    <KeyRound size={14} /> 自定义接口（高级）
                    {isCustomProvider && <span className="adv-active-tag">当前生效</span>}
                  </span>
                  {advancedOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                </button>

                {advancedOpen && (
                  <div className="vlm-advanced-body">
                    <p className="hint">
                      如需改用自己的 Gemini 或 OpenAI 兼容视觉模型接口，可在此切换并填写密钥（密钥仅保留在当前页面，刷新后清除）。
                    </p>
                    <div className="seg-control">
                      <button
                        type="button"
                        className={settings.vlm.provider === 'gemini' ? 'active' : ''}
                        onClick={() => selectCustom('gemini')}
                      >
                        Gemini Vision
                      </button>
                      <button
                        type="button"
                        className={settings.vlm.provider === 'openai' ? 'active' : ''}
                        onClick={() => selectCustom('openai')}
                      >
                        OpenAI 兼容接口
                      </button>
                    </div>

                    {isCustomProvider && (
                      <>
                        <div className="field-row">
                          <label>API Key</label>
                          <input
                            type="password"
                            value={settings.vlm.apiKey}
                            onChange={(e) => updateVlm({ apiKey: e.target.value })}
                            placeholder="输入自定义 API Key（仅存本地）"
                          />
                        </div>

                        {settings.vlm.provider === 'openai' && (
                          <div className="field-row">
                            <label>Base URL</label>
                            <input
                              type="text"
                              value={settings.vlm.baseUrl}
                              onChange={(e) => updateVlm({ baseUrl: e.target.value })}
                              placeholder="https://api.openai.com/v1"
                            />
                          </div>
                        )}

                        <div className="field-row">
                          <label>模型名称</label>
                          <input
                            type="text"
                            value={settings.vlm.model}
                            onChange={(e) => updateVlm({ model: e.target.value })}
                            placeholder={
                              settings.vlm.provider === 'gemini' ? 'gemini-2.5-flash' : 'gpt-4o-mini'
                            }
                          />
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="settings-section">
          <label className="sec-title" htmlFor="lens-setting">原地环拍 · 镜头离地高（mm）</label>
          <div className="field-row">
            <input
              id="lens-setting"
              type="number"
              inputMode="numeric"
              min={400}
              max={2200}
              style={{ width: '100%', minHeight: 44, fontSize: 16 }}
              aria-invalid={!!lens && !validLensHeight(Number(lens))}
              aria-describedby="lens-hint"
              placeholder="留空按 1350 mm 估算"
              value={lens}
              onChange={(e) => {
                const value = e.target.value;
                setLens(value);
                if (!value || validLensHeight(Number(value))) {
                  onChange({ ...settings, lensHeightMm: value ? Number(value) : undefined });
                }
              }}
            />
          </div>
          <p className="hint" id="lens-hint">{lens&&!validLensHeight(Number(lens))?'未保存。请输入 400 到 2200 之间的整数，或清空恢复默认。':'量后置镜头中心到地面的垂直距离。实时环拍和导入环拍视频共用此值，换拍摄高度时请更新。'}</p>
        </div>

        {/* KEYFRAME SAMPLING */}
        <div className="settings-section">
          <div className="sec-title">
            <Sliders size={15} /> 视频关键帧采样：{settings.keyframeCount} 帧
          </div>
          <input
            type="range"
            min={6}
            max={20}
            value={settings.keyframeCount}
            onChange={(e) => onChange({ ...settings, keyframeCount: Number(e.target.value) })}
          />
          <p className="hint">手机上传视频建图时建议 10~14 帧，兼顾点云密度与重建速度。</p>
        </div>

        {/* ON-DEVICE MODEL MIRROR */}
        <div className="settings-section">
          <div className="sec-title">
            <Globe size={15} /> 端侧深度模型下载线路
          </div>
          <div className="seg-control">
            <button
              type="button"
              className={settings.mirror === 'auto' ? 'active' : ''}
              onClick={() => onChange({ ...settings, mirror: 'auto' })}
            >
              自动测速
            </button>
            <button
              type="button"
              className={settings.mirror === 'hf-mirror' ? 'active' : ''}
              onClick={() => onChange({ ...settings, mirror: 'hf-mirror' })}
            >
              国内加速
            </button>
            <button
              type="button"
              className={settings.mirror === 'huggingface' ? 'active' : ''}
              onClick={() => onChange({ ...settings, mirror: 'huggingface' })}
            >
              官方线路
            </button>
          </div>
        </div>

        <LogSection />

        <div className="modal-footer">
          <button className="btn-primary" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </div>
  );
};
