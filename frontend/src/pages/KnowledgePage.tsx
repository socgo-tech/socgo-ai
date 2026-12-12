import React, { useCallback, useEffect, useState } from 'react';
import { BookOpen, Check, Code2, Edit3, Megaphone, Plus, Search, ShieldCheck, SlidersHorizontal, Sparkles, Target, X } from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import {
  DateRangeFilter,
  INITIAL_DATE_RANGE,
  isDateRangeActive,
  matchesDateRange,
  type DateRangeValue,
} from '@/components/DateRangeFilter';
import { formatShortDateVi, KNOWLEDGE_LAYER_META, normalizeVi, pad2 } from '@/lib/utils';
import type {
  DepartmentCode,
  KnowledgeItem,
  KnowledgeLayer,
  ProcessUpgrade,
  Project,
  SkillItem,
} from '@/types';

const LAYERS: KnowledgeLayer[] = ['ceo', 'company', 'project', 'agent', 'task', 'shared', 'process'];

export function KnowledgePage() {
  const { showToast } = useToast();
  const [tab, setTab] = useState<'memory' | 'skills' | 'upgrades'>('memory');
  const [knowledge, setKnowledge] = useState<KnowledgeItem[]>([]);
  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [upgrades, setUpgrades] = useState<ProcessUpgrade[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [query, setQuery] = useState('');
  const [selectedLayer, setSelectedLayer] = useState<KnowledgeLayer | ''>('');
  const [verifiedFilter, setVerifiedFilter] = useState<'' | 'verified' | 'pending'>('');
  const [projectFilter, setProjectFilter] = useState('');
  const [skillDeptFilter, setSkillDeptFilter] = useState<'' | DepartmentCode>('');
  const [dateRange, setDateRange] = useState<DateRangeValue>(INITIAL_DATE_RANGE);
  const [mobileFilterOpen, setMobileFilterOpen] = useState(false);

  // Add/Edit Knowledge modal
  const [kModalOpen, setKModalOpen] = useState(false);
  const [editingK, setEditingK] = useState<KnowledgeItem | null>(null);
  const [kTitle, setKTitle] = useState('');
  const [kLayer, setKLayer] = useState<KnowledgeLayer>('company');
  const [kProjectId, setKProjectId] = useState('');
  const [kContent, setKContent] = useState('');
  const [kTags, setKTags] = useState('');
  const [kVerified, setKVerified] = useState(true);

  // Add/Edit Skill modal
  const [sModalOpen, setSModalOpen] = useState(false);
  const [editingS, setEditingS] = useState<SkillItem | null>(null);
  const [sName, setSName] = useState('');
  const [sDesc, setSDesc] = useState('');
  const [sSteps, setSSteps] = useState('');
  const [sTools, setSTools] = useState('');
  const [sQuality, setSQuality] = useState('');
  const [sTemplate, setSTemplate] = useState('');
  const [sDept, setSDept] = useState<DepartmentCode>('tech');
  const [saving, setSaving] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const [kList, sList, pList, uList] = await Promise.all([
        api.listKnowledge(),
        api.listSkills(),
        api.listProjects(),
        api.listProcessUpgrades().catch(() => []),
      ]);
      setKnowledge(kList);
      setSkills(sList);
      setProjects(pList);
      setUpgrades(uList);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải kho tri thức.');
    }
  }, [showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useRealtime(['knowledge', 'skills', 'process_upgrades'], loadData);

  const handleDecideUpgrade = async (id: string, status: 'approved' | 'rejected') => {
    try {
      await api.decideProcessUpgrade(id, status);
      await loadData();
      showToast(
        status === 'approved'
          ? 'Đã duyệt áp dụng nâng cấp quy trình — AI CEO sẽ tự động áp dụng cho các kế hoạch tới.'
          : 'Đã bỏ qua đề xuất nâng cấp quy trình.'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể cập nhật đề xuất.');
    }
  };

  const openNewKnowledge = () => {
    setEditingK(null);
    setKTitle('');
    setKLayer(selectedLayer || 'company');
    setKProjectId('');
    setKContent('');
    setKTags('');
    setKVerified(true);
    setKModalOpen(true);
  };

  const openEditKnowledge = (item: KnowledgeItem) => {
    setEditingK(item);
    setKTitle(item.title);
    setKLayer(item.layer);
    setKProjectId(item.project_id || '');
    setKContent(item.content);
    setKTags(item.tags.join(', '));
    setKVerified(item.verified);
    setKModalOpen(true);
  };

  const handleSaveKnowledge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!kTitle.trim() || !kContent.trim()) return;
    setSaving(true);
    try {
      const payload = {
        title: kTitle.trim(),
        layer: kLayer,
        project_id: kProjectId || null,
        content: kContent.trim(),
        tags: kTags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
        verified: kVerified,
      };
      if (editingK) {
        await api.updateKnowledge(editingK.id, payload);
        showToast('Đã cập nhật mục tri thức.');
      } else {
        await api.createKnowledge(payload);
        showToast('Đã thêm tri thức mới vào kho.');
      }
      setKModalOpen(false);
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Lưu tri thức thất bại.');
    } finally {
      setSaving(false);
    }
  };

  const openNewSkill = () => {
    setEditingS(null);
    setSName('');
    setSDesc('');
    setSSteps('');
    setSTools('');
    setSQuality('');
    setSTemplate('');
    setSDept('tech');
    setSModalOpen(true);
  };

  const openEditSkill = (item: SkillItem) => {
    setEditingS(item);
    setSName(item.name);
    setSDesc(item.description);
    setSSteps(item.steps);
    setSTools(item.tools.join(', '));
    setSQuality(item.quality_standard);
    setSTemplate(item.output_template);
    setSDept(item.department_code || 'tech');
    setSModalOpen(true);
  };

  const handleSaveSkill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sName.trim()) return;
    setSaving(true);
    try {
      const payload = {
        name: sName.trim(),
        description: sDesc.trim(),
        steps: sSteps.trim(),
        tools: sTools
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
        quality_standard: sQuality.trim(),
        output_template: sTemplate.trim(),
        department_code: sDept,
      };
      if (editingS) {
        await api.updateSkill(editingS.id, payload);
        showToast('Đã cập nhật kỹ năng.');
      } else {
        await api.createSkill(payload);
        showToast('Đã thêm kỹ năng mới.');
      }
      setSModalOpen(false);
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Lưu kỹ năng thất bại.');
    } finally {
      setSaving(false);
    }
  };

  const verifiedCount = knowledge.filter((k) => k.verified).length;
  const pendingVerifyCount = knowledge.length - verifiedCount;
  const qNorm = normalizeVi(query);

  const activeFilterCount =
    (tab === 'memory'
      ? (selectedLayer ? 1 : 0) + (verifiedFilter ? 1 : 0) + (projectFilter ? 1 : 0)
      : skillDeptFilter
        ? 1
        : 0) + (isDateRangeActive(dateRange) ? 1 : 0);
  const hasFilters = Boolean(query.trim() || activeFilterCount > 0);

  const filteredKnowledge = knowledge.filter((k) => {
    const matchLayer = !selectedLayer || k.layer === selectedLayer;
    const matchVerified =
      !verifiedFilter || (verifiedFilter === 'verified' ? k.verified : !k.verified);
    const matchProject = !projectFilter || k.project_id === projectFilter;
    const matchDate = matchesDateRange(k.updated_at || k.created_at, dateRange);
    const matchQ =
      !qNorm ||
      normalizeVi(k.title).includes(qNorm) ||
      normalizeVi(k.content).includes(qNorm) ||
      k.tags.some((tag) => normalizeVi(tag).includes(qNorm));
    return matchLayer && matchVerified && matchProject && matchDate && matchQ;
  });

  const filteredSkills = skills.filter((s) => {
    const matchDept = !skillDeptFilter || s.department_code === skillDeptFilter;
    const matchDate = matchesDateRange(s.created_at, dateRange);
    const matchQ =
      !qNorm ||
      normalizeVi(s.name).includes(qNorm) ||
      normalizeVi(s.description).includes(qNorm) ||
      (s.tools || []).some((t) => normalizeVi(t).includes(qNorm));
    return matchDept && matchDate && matchQ;
  });

  const pendingUpgradesCount = upgrades.filter((u) => u.status === 'pending').length;

  return (
    <div className="kb-page">
      <div className="pagehead kb-head">
        <div className="kb-head-text">
          <h1>Kho tri thức</h1>
          <p>Bộ nhớ phân 7 tầng (bao gồm Quy trình & Rút kinh nghiệm), kho kỹ năng và đề xuất nâng cấp.</p>
        </div>
        <div className="kb-head-cta">
          {tab === 'memory' ? (
            <button type="button" className="btn primary kb-add-btn" onClick={openNewKnowledge}>
              <Plus className="icon" />
              <span>Thêm tri thức</span>
            </button>
          ) : (
            <button type="button" className="btn primary kb-add-btn" onClick={openNewSkill}>
              <Plus className="icon" />
              <span>Thêm kỹ năng</span>
            </button>
          )}
        </div>
      </div>

      <div className="grid3 kb-stats">
        <button
          type="button"
          className="card stat kb-stat-card"
          onClick={() => {
            setTab('memory');
            setVerifiedFilter('');
          }}
        >
          <div className="between kb-stat-top">
            <span className="label">Mục tri thức</span>
            <span className="tileicon">
              <BookOpen className="icon" />
            </span>
          </div>
          <div className="num">{pad2(knowledge.length)}</div>
          <div className="delta">{verifiedCount} đã xác minh</div>
        </button>

        <button
          type="button"
          className="card stat kb-stat-card"
          onClick={() => setTab('skills')}
        >
          <div className="between kb-stat-top">
            <span className="label">Kỹ năng dùng lại</span>
            <span className="tileicon purple">
              <Sparkles className="icon" />
            </span>
          </div>
          <div className="num">{pad2(skills.length)}</div>
          <div className="delta">3 phòng chuyên môn</div>
        </button>

        <button
          type="button"
          className="card stat kb-stat-card"
          onClick={() => {
            setTab('memory');
            setVerifiedFilter('pending');
          }}
        >
          <div className="between kb-stat-top">
            <span className="label">Chờ xác minh</span>
            <span className="tileicon orange">
              <ShieldCheck className="icon" />
            </span>
          </div>
          <div className="num">{pad2(pendingVerifyCount)}</div>
          <div className="delta">Chưa chuẩn công ty</div>
        </button>
      </div>

      <div className="tabs kb-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'memory'}
          className={`tab kb-tab ${tab === 'memory' ? 'active' : ''}`}
          onClick={() => setTab('memory')}
        >
          <span className="kb-tab-full">Bộ nhớ phân tầng</span>
          <span className="kb-tab-short">Phân tầng</span>
          <span className="kb-tab-count">{knowledge.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'skills'}
          className={`tab kb-tab ${tab === 'skills' ? 'active' : ''}`}
          onClick={() => setTab('skills')}
        >
          <span className="kb-tab-full">Kho kỹ năng</span>
          <span className="kb-tab-short">Kỹ năng</span>
          <span className="kb-tab-count">{skills.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'upgrades'}
          className={`tab kb-tab ${tab === 'upgrades' ? 'active' : ''}`}
          onClick={() => setTab('upgrades')}
        >
          <span className="kb-tab-full">Nâng cấp quy trình</span>
          <span className="kb-tab-short">Nâng cấp</span>
          <span className="kb-tab-count">{pendingUpgradesCount}</span>
        </button>
      </div>

      <div className={`tasks-toolbar kb-toolbar${mobileFilterOpen ? ' is-filters-open' : ''}`}>
        <div className="kb-search-row">
          <div className="tasks-search-box">
            <Search className="tasks-search-ico" />
            <input
              type="search"
              placeholder={
                tab === 'memory'
                  ? 'Tìm tri thức theo tiêu đề, nội dung, thẻ...'
                  : 'Tìm tên kỹ năng, mô tả, công cụ...'
              }
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button type="button" className="tasks-clear-x" aria-label="Xóa tìm kiếm" onClick={() => setQuery('')}>
                <X style={{ width: 13, height: 13 }} />
              </button>
            )}
          </div>

          <button
            type="button"
            className={`kb-filter-toggle${mobileFilterOpen || activeFilterCount > 0 ? ' is-active' : ''}`}
            aria-expanded={mobileFilterOpen}
            onClick={() => setMobileFilterOpen((v) => !v)}
          >
            <SlidersHorizontal style={{ width: 15, height: 15 }} />
            <span>Lọc</span>
            {activeFilterCount > 0 && <span className="kb-filter-badge">{activeFilterCount}</span>}
          </button>
        </div>

        <div className="tasks-filter-selects kb-filter-selects">
          {tab === 'memory' ? (
            <>
              <select
                className="tasks-select"
                aria-label="Lọc theo tầng bộ nhớ"
                value={selectedLayer}
                onChange={(e) => setSelectedLayer(e.target.value as KnowledgeLayer | '')}
              >
                <option value="">Tất cả 7 tầng</option>
                {LAYERS.map((l) => (
                  <option key={l} value={l}>
                    {KNOWLEDGE_LAYER_META[l].label}
                  </option>
                ))}
              </select>

              <select
                className="tasks-select"
                aria-label="Lọc trạng thái xác minh"
                value={verifiedFilter}
                onChange={(e) => setVerifiedFilter(e.target.value as '' | 'verified' | 'pending')}
              >
                <option value="">Tất cả xác minh</option>
                <option value="verified">Đã xác minh</option>
                <option value="pending">Chờ xác minh</option>
              </select>

              {projects.length > 0 && (
                <select
                  className="tasks-select"
                  aria-label="Lọc theo dự án"
                  value={projectFilter}
                  onChange={(e) => setProjectFilter(e.target.value)}
                >
                  <option value="">Tất cả dự án</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
            </>
          ) : (
            <select
              className="tasks-select"
              aria-label="Lọc kỹ năng theo phòng ban"
              value={skillDeptFilter}
              onChange={(e) => setSkillDeptFilter(e.target.value as '' | DepartmentCode)}
            >
              <option value="">Tất cả phòng ban</option>
              <option value="tech">AI Tech</option>
              <option value="marketing">AI Marketing</option>
              <option value="sales">AI Sales</option>
            </select>
          )}

          <DateRangeFilter value={dateRange} onChange={setDateRange} label="Lọc thời gian kho tri thức" />

          {hasFilters && (
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => {
                setQuery('');
                setSelectedLayer('');
                setVerifiedFilter('');
                setProjectFilter('');
                setSkillDeptFilter('');
                setDateRange(INITIAL_DATE_RANGE);
              }}
            >
              <X style={{ width: 13, height: 13 }} />
              Đặt lại
            </button>
          )}
        </div>
      </div>

      {tab === 'memory' ? (
        <>
          <div className="grid3 kb-layers">
            {LAYERS.map((layer) => {
              const meta = KNOWLEDGE_LAYER_META[layer];
              const count = knowledge.filter((k) => k.layer === layer).length;
              const isSelected = selectedLayer === layer;
              return (
                <button
                  key={layer}
                  type="button"
                  className={`card stack kb-layer-card${isSelected ? ' is-selected' : ''}`}
                  style={{
                    textAlign: 'left',
                    borderColor: isSelected ? '#2563eb' : undefined,
                    background: isSelected ? '#f4f8ff' : undefined,
                  }}
                  onClick={() => setSelectedLayer(isSelected ? '' : layer)}
                >
                  <div className="between kb-layer-top">
                    <span className="avatar">{meta.code}</span>
                    <span className={`badge ${meta.badge}`}>{count} mục</span>
                  </div>
                  <div className="kb-layer-body">
                    <h2>{meta.label}</h2>
                    <p className="muted small kb-layer-desc" style={{ marginTop: 4 }}>
                      {meta.desc}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>

          <section className="card kb-list-card">
            <div className="between kb-list-head" style={{ marginBottom: 15 }}>
              <div>
                <h2>
                  Danh sách tri thức
                  {selectedLayer ? ` · ${KNOWLEDGE_LAYER_META[selectedLayer].label}` : ''}
                </h2>
                <p className="muted small">{filteredKnowledge.length} mục tri thức hiển thị</p>
              </div>
              {selectedLayer && (
                <button type="button" className="btn ghost sm" onClick={() => setSelectedLayer('')}>
                  Xem tất cả tầng
                </button>
              )}
            </div>

            {filteredKnowledge.length === 0 ? (
              <div className="empty">Chưa có mục tri thức nào phù hợp.</div>
            ) : (
              filteredKnowledge.map((item) => {
                const layerMeta = KNOWLEDGE_LAYER_META[item.layer];
                return (
                  <div key={item.id} className="listrow kb-item">
                    <span className="avatar kb-item-av">{layerMeta.code}</span>
                    <div className="grow kb-item-main">
                      <div className="kb-item-top">
                        <div className="strong small kb-item-title">{item.title}</div>
                        <span className={`badge kb-item-status-m ${item.verified ? 'green' : 'yellow'}`}>
                          {item.verified ? 'Đã xác minh' : 'Chờ xác minh'}
                        </span>
                      </div>
                      <div className="muted tiny kb-item-content" style={{ marginTop: 2 }}>
                        {item.content}
                      </div>
                      <div className="row wrap kb-item-meta" style={{ marginTop: 6, gap: 6 }}>
                        <span className={`badge ${layerMeta.badge}`}>{layerMeta.label}</span>
                        <span className="tiny muted">
                          v{item.version} · {formatShortDateVi(item.updated_at)}
                        </span>
                        {item.tags.map((t, i) => (
                          <span key={i} className="filechip">
                            #{t}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div className="kb-item-actions">
                      <span className={`badge kb-item-status-d ${item.verified ? 'green' : 'yellow'}`}>
                        {item.verified ? 'Đã xác minh' : 'Chờ xác minh'}
                      </span>
                      <button
                        type="button"
                        className="btn kb-edit-btn"
                        onClick={() => openEditKnowledge(item)}
                      >
                        <Edit3 className="icon" />
                        Sửa
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </section>
        </>
      ) : tab === 'skills' ? (
        <div className="grid3">
          {filteredSkills.length === 0 ? (
            <div className="card empty">Chưa có kỹ năng nào phù hợp.</div>
          ) : (
            filteredSkills.map((sk) => {
              const IconComp =
                sk.department_code === 'marketing'
                  ? Megaphone
                  : sk.department_code === 'sales'
                  ? Target
                  : Code2;
              const tone =
                sk.department_code === 'marketing'
                  ? 'orange'
                  : sk.department_code === 'sales'
                  ? 'green'
                  : '';
              const deptLabel =
                sk.department_code === 'marketing'
                  ? 'AI Marketing'
                  : sk.department_code === 'sales'
                  ? 'AI Sales'
                  : 'AI Tech';

              return (
                <section key={sk.id} className="card stack">
                  <div className="between">
                    <span className={`tileicon ${tone}`}>
                      <IconComp className="icon" />
                    </span>
                    <span className="badge green">v{sk.version}</span>
                  </div>
                  <div>
                    <h2>{sk.name}</h2>
                    <p className="small muted" style={{ marginTop: 4 }}>
                      {deptLabel} · {sk.usage_count} lần sử dụng
                    </p>
                  </div>
                  <p className="small muted">{sk.description}</p>
                  {sk.quality_standard && (
                    <div className="tiny muted">
                      <b>Tiêu chuẩn chất lượng:</b> {sk.quality_standard}
                    </div>
                  )}
                  <div className="row wrap" style={{ gap: 6 }}>
                    {sk.tools.map((tool, i) => (
                      <span key={i} className="filechip">
                        {tool}
                      </span>
                    ))}
                  </div>
                  <button type="button" className="btn" onClick={() => openEditSkill(sk)}>
                    <Edit3 className="icon" />
                    Xem / Sửa kỹ năng
                  </button>
                </section>
              );
            })
          )}
        </div>
      ) : (
        <section className="card">
          <div className="between wrap" style={{ marginBottom: 15, gap: 8 }}>
            <div>
              <h2>Đề xuất nâng cấp quy trình & prompt từ AI CEO</h2>
              <p className="muted small">
                Các đề xuất Giám đốc bấm "Duyệt áp dụng" sẽ tự động được AI CEO đưa vào các kế hoạch tiếp theo.
              </p>
            </div>
          </div>

          {upgrades.length === 0 ? (
            <div className="empty">
              Chưa có đề xuất nâng cấp quy trình nào. AI CEO sẽ tự đề xuất sau khi hoàn thành mỗi kế hoạch.
            </div>
          ) : (
            <div className="stack" style={{ gap: 10 }}>
              {upgrades.map((up) => {
                const badgeCls =
                  up.status === 'approved' ? 'green' : up.status === 'rejected' ? 'neutral' : 'orange';
                const statusTxt =
                  up.status === 'approved'
                    ? 'Đã áp dụng'
                    : up.status === 'rejected'
                    ? 'Đã bỏ qua'
                    : 'Chờ duyệt áp dụng';
                return (
                  <div key={up.id} className="listrow" style={{ alignItems: 'flex-start' }}>
                    <span className="avatar">NC</span>
                    <div className="grow">
                      <div className="row wrap" style={{ gap: 6 }}>
                        <strong className="small">{up.title}</strong>
                        <span className={`badge ${badgeCls}`}>{statusTxt}</span>
                        <span className="filechip">{up.category}</span>
                        {up.department_code && <span className="filechip">{up.department_code}</span>}
                        {up.plan_code && <span className="tiny muted">{up.plan_code}</span>}
                      </div>
                      {up.current_behavior && (
                        <div className="tiny muted" style={{ marginTop: 4 }}>
                          <b>Hiện trạng:</b> {up.current_behavior}
                        </div>
                      )}
                      <div className="small" style={{ marginTop: 4, color: 'var(--ink)' }}>
                        <b>Đề xuất:</b> {up.proposed_change}
                      </div>
                      {up.expected_impact && (
                        <div className="tiny muted" style={{ marginTop: 3 }}>
                          <b>Hiệu quả kỳ vọng:</b> {up.expected_impact}
                        </div>
                      )}
                    </div>
                    {up.status === 'pending' && (
                      <div className="row" style={{ gap: 6, flexShrink: 0 }}>
                        <button
                          type="button"
                          className="btn sm primary"
                          onClick={() => handleDecideUpgrade(up.id, 'approved')}
                        >
                          <Check style={{ width: 13, height: 13 }} />
                          Duyệt áp dụng
                        </button>
                        <button
                          type="button"
                          className="btn sm ghost"
                          onClick={() => handleDecideUpgrade(up.id, 'rejected')}
                        >
                          <X style={{ width: 13, height: 13 }} />
                          Bỏ qua
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Modal Thêm / Sửa Tri thức */}
      <Dialog open={kModalOpen} onOpenChange={setKModalOpen}>
        <DialogContent
          title={editingK ? 'Chỉnh sửa mục tri thức' : 'Thêm mục tri thức mới'}
          description="Mọi thay đổi tự động tăng phiên bản để theo dõi lịch sử chuẩn hóa."
        >
          <form className="stack" onSubmit={handleSaveKnowledge}>
            <label className="small strong">
              Tiêu đề
              <input
                className="field"
                required
                value={kTitle}
                onChange={(e) => setKTitle(e.target.value)}
                placeholder="Ví dụ: Quy chuẩn thiết kế nút bấm Mobile"
              />
            </label>
            <div className="grid2">
              <label className="small strong">
                Tầng bộ nhớ
                <select
                  className="field"
                  value={kLayer}
                  onChange={(e) => setKLayer(e.target.value as KnowledgeLayer)}
                >
                  {LAYERS.map((l) => (
                    <option key={l} value={l}>
                      {KNOWLEDGE_LAYER_META[l].label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="small strong">
                Gắn dự án (tùy chọn)
                <select
                  className="field"
                  value={kProjectId}
                  onChange={(e) => setKProjectId(e.target.value)}
                >
                  <option value="">Toàn công ty</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className="small strong">
              Nội dung tri thức
              <textarea
                className="field"
                required
                value={kContent}
                onChange={(e) => setKContent(e.target.value)}
                placeholder="Nội dung chi tiết quy trình, quy ước hoặc bài học..."
              />
            </label>
            <label className="small strong">
              Thẻ phân loại (ngăn cách bằng dấu phẩy)
              <input
                className="field"
                value={kTags}
                onChange={(e) => setKTags(e.target.value)}
                placeholder="quy trình, ui, mvp"
              />
            </label>
            <label className="row small">
              <input
                type="checkbox"
                checked={kVerified}
                onChange={(e) => setKVerified(e.target.checked)}
              />
              Đã xác minh làm chuẩn công ty
            </label>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn" onClick={() => setKModalOpen(false)}>
                Hủy
              </button>
              <button type="submit" className="btn primary" disabled={saving}>
                {saving ? 'Đang lưu...' : 'Lưu tri thức'}
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Modal Thêm / Sửa Kỹ năng */}
      <Dialog open={sModalOpen} onOpenChange={setSModalOpen}>
        <DialogContent
          title={editingS ? 'Chỉnh sửa kỹ năng' : 'Thêm kỹ năng dùng lại mới'}
          description="Chuẩn hóa các bước thực thi, công cụ, tiêu chuẩn chất lượng và mẫu đầu ra."
        >
          <form className="stack" onSubmit={handleSaveSkill}>
            <div className="grid2">
              <label className="small strong">
                Tên kỹ năng
                <input
                  className="field"
                  required
                  value={sName}
                  onChange={(e) => setSName(e.target.value)}
                />
              </label>
              <label className="small strong">
                Phòng áp dụng
                <select
                  className="field"
                  value={sDept}
                  onChange={(e) => setSDept(e.target.value as DepartmentCode)}
                >
                  <option value="tech">AI Tech</option>
                  <option value="marketing">AI Marketing</option>
                  <option value="sales">AI Sales</option>
                </select>
              </label>
            </div>
            <label className="small strong">
              Mô tả
              <input
                className="field"
                value={sDesc}
                onChange={(e) => setSDesc(e.target.value)}
              />
            </label>
            <label className="small strong">
              Các bước thực hiện
              <textarea
                className="field"
                value={sSteps}
                onChange={(e) => setSSteps(e.target.value)}
              />
            </label>
            <label className="small strong">
              Công cụ sử dụng (ngăn cách dấu phẩy)
              <input
                className="field"
                value={sTools}
                onChange={(e) => setSTools(e.target.value)}
              />
            </label>
            <label className="small strong">
              Tiêu chuẩn chất lượng
              <input
                className="field"
                value={sQuality}
                onChange={(e) => setSQuality(e.target.value)}
              />
            </label>
            <label className="small strong">
              Mẫu đầu ra
              <input
                className="field"
                value={sTemplate}
                onChange={(e) => setSTemplate(e.target.value)}
              />
            </label>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn" onClick={() => setSModalOpen(false)}>
                Hủy
              </button>
              <button type="submit" className="btn primary" disabled={saving}>
                {saving ? 'Đang lưu...' : 'Lưu kỹ năng'}
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
