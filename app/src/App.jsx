import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { useAuth } from "./auth/AuthContext";
import LoginPage from "./auth/LoginPage";
import RedefinirSenhaPage from "./auth/RedefinirSenhaPage";
import { ClientProvider } from "./context/ClientContext";
import { PeriodProvider } from "./context/PeriodContext";
import AppLayout from "./layout/AppLayout";
import HomePage from "./pages/HomePage";
import AjustesPage from "./pages/AjustesPage";
import EntradasPage from "./pages/EntradasPage";
import SaidasPage from "./pages/SaidasPage";
import ContasAPagarPage from "./pages/ContasAPagarPage";
import DespesasPage from "./pages/DespesasPage";
import CaixaPage from "./pages/CaixaPage";
import BalancoPage from "./pages/BalancoPage";
import DrePage from "./pages/DrePage";
import RelatoriosPage from "./pages/RelatoriosPage";
import SearchPage from "./pages/SearchPage";
import AssistedAccess from "./components/AssistedAccess";
import ProductFooter from './components/ProductFooter';
import AjudaPage from './pages/public/AjudaPage';
import PrivacidadePage from './pages/public/PrivacidadePage';
import { isInternalRole } from './auth/roles';

/** Nega antes de montar páginas/hooks; o backend repete a autorização efetiva. */
function InternalFinancialReport({ children }) {
  const { user } = useAuth();
  if (isInternalRole(user?.papel)) return children;
  return <div className="page"><h1 className="page-title">Relatório indisponível</h1><p role="status">Este relatório ainda não está disponível para clientes.</p><a href="/">Voltar à Visão geral</a></div>;
}

// Beta 1.2: as 8 abas do escopo todas roteadas. Home/Ajustes/Entradas/
// Saídas/Despesas/Caixa com dado real; Balanço/DRE ainda são só o aviso
// "em aberto" — faltam decisão de estrutura (Balanço) e front da tabela
// contábil (DRE, que já tem endpoint pronto no backend).

export default function App() {
  return <div className="product-frame"><div className="product-frame-content"><AppContent /></div><ProductFooter /></div>;
}
function AppContent() {
  const { pathname } = useLocation();
  const { user, checkingSession, canReturn } = useAuth();

  if (pathname === '/ajuda') return <AjudaPage />;
  if (pathname === '/privacidade') return <PrivacidadePage />;
  if (checkingSession) {
    return null;
  }

  if (!user) {
    if (canReturn) return <AssistedAccess expired />;
    return (
      <Routes>
        <Route path="/redefinir-senha" element={<RedefinirSenhaPage />} />
        <Route path="*" element={<LoginPage />} />
      </Routes>
    );
  }

  return (
    <ClientProvider>
      <PeriodProvider>
        <Routes>
          <Route element={<AppLayout />}>
            <Route path="/" element={<HomePage />} />
            <Route path="/busca" element={<SearchPage />} />
            <Route path="/entradas" element={<EntradasPage />} />
            <Route path="/saidas" element={<SaidasPage />} />
            <Route path="/contas-a-pagar" element={<ContasAPagarPage />} />
            <Route path="/despesas" element={<DespesasPage />} />
            <Route path="/caixa" element={<CaixaPage />} />
            <Route path="/balanco" element={<InternalFinancialReport><BalancoPage /></InternalFinancialReport>} />
            <Route path="/dre" element={<InternalFinancialReport><DrePage /></InternalFinancialReport>} />
            <Route path="/relatorios" element={<RelatoriosPage />} />
            <Route path="/ajustes" element={<AjustesPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </PeriodProvider>
    </ClientProvider>
  );
}
