import { useState } from 'react';
import api from '../../api/axiosInstance';
import { useLanguage } from '../../context/LanguageContext';
import { DetailSection } from './UserRestrictions';

// "User Roles" section (replaces the old admin-side Restrictions panel):
// every Branch Code / Role ID combination this user holds, from
// SMTB_USER_ROLE (adminController.getUserRoles). Loaded only when opened.
export default function UserRoles({ userId }) {
  const { t } = useLanguage();
  const [state, setState] = useState({ loading: false, error: null, data: null });

  const load = () => {
    if (state.data || state.loading) return;
    setState({ loading: true, error: null, data: null });
    api.get(`/admin/clients/${userId}/user-roles`)
      .then((res) => setState({ loading: false, error: null, data: res.data.data }))
      .catch((err) => setState({ loading: false, error: err.response?.data?.message || t('user_roles_load_failed'), data: null }));
  };

  return (
    <DetailSection title={t('user_roles_title')} onOpen={load}>
      {state.loading && <div style={s.note}>{t('loading')}</div>}
      {state.error && <div style={s.error}>{state.error}</div>}
      {state.data && (
        state.data.roles.length
          ? (
            <table style={s.table}>
              <thead>
                <tr>
                  <th style={s.th}>{t('col_branch_code')}</th>
                  <th style={s.th}>{t('col_role_id')}</th>
                </tr>
              </thead>
              <tbody>
                {state.data.roles.map((r, i) => (
                  <tr key={`${r.branchCode}-${r.roleId}-${i}`}>
                    <td style={s.td}>{r.branchCode}</td>
                    <td style={s.td}>{r.roleId}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
          : <div style={s.note}>{t('user_roles_none')}</div>
      )}
    </DetailSection>
  );
}

const s = {
  note:  { fontSize: '12px', color: 'var(--text-muted)' },
  error: { fontSize: '13px', color: 'var(--tone-danger-fg)' },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: '13px' },
  th:    { textAlign: 'start', padding: '8px 10px', borderBottom: '1px solid var(--border)', color: 'var(--text-muted)', fontWeight: 600 },
  td:    { padding: '8px 10px', borderBottom: '1px solid var(--border)', fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace' },
};
