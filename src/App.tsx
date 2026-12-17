import { FluentProvider } from '@fluentui/react-components';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import ProjectDashboard from './pages/ProjectDashboard';
import StudioEditor from './pages/StudioEditor';
import { zynqLightTheme } from './theme/fluentTheme';

export default function App() {
  return (
    <FluentProvider theme={zynqLightTheme}>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<ProjectDashboard />} />
          <Route path="/projects/:id" element={<StudioEditor />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </FluentProvider>
  );
}
