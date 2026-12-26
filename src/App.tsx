import { useEffect } from 'react';
import { FluentProvider, Spinner } from '@fluentui/react-components';
import { BrowserRouter, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { api } from './api/client';
import ProjectDashboard from './pages/ProjectDashboard';
import StudioEditor from './pages/StudioEditor';
import { zynqLightTheme } from './theme/fluentTheme';

export const LAST_PROJECT_STORAGE_KEY = 'zynq_last_project_id';
const DEFAULT_PRESET_NAME = 'axi_gpio_led_blink';

function StartupRedirect() {
  const navigate = useNavigate();

  useEffect(() => {
    let active = true;
    api
      .listProjects()
      .then((list) => {
        if (!active) return;
        if (list.length === 0) {
          navigate('/projects', { replace: true });
          return;
        }
        let savedId: number | null = null;
        try {
          const raw = window.localStorage.getItem(LAST_PROJECT_STORAGE_KEY);
          if (raw) {
            const parsed = Number(raw);
            if (Number.isInteger(parsed) && parsed > 0) savedId = parsed;
          }
        } catch {
          // ignore storage errors
        }
        const savedProject = savedId ? list.find((p) => p.id === savedId) : undefined;
        const defaultProject = list.find((p) => p.name === DEFAULT_PRESET_NAME);
        const target = savedProject || defaultProject || list[0];
        navigate(`/projects/${target.id}`, { replace: true });
      })
      .catch(() => {
        if (active) navigate('/projects', { replace: true });
      });
    return () => {
      active = false;
    };
  }, [navigate]);

  return (
    <div className="h-screen flex items-center justify-center bg-[#F8F9FB]">
      <Spinner label="Opening ZYNQ Programmable Studio workspace..." />
    </div>
  );
}

export default function App() {
  return (
    <FluentProvider theme={zynqLightTheme}>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<StartupRedirect />} />
          <Route path="/projects" element={<ProjectDashboard />} />
          <Route path="/projects/:id" element={<StudioEditor />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </FluentProvider>
  );
}
