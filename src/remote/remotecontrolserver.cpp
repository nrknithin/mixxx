// AI-generated code (Claude, an AI agent): start. Review before use or submission.
#include "remote/remotecontrolserver.h"

#include <QHostAddress>
#include <QJsonArray>
#include <QJsonDocument>
#include <QTcpServer>
#include <QTcpSocket>
#include <cmath>

#include "control/control.h"
#include "control/controlproxy.h"
#include "mixer/playerinfo.h"
#include "mixer/playermanager.h"
#include "moc_remotecontrolserver.cpp"
#include "track/track.h"
#include "util/logger.h"
#include "util/versionstore.h"

namespace {

const mixxx::Logger kLogger("RemoteControlServer");

const QString kConfigGroup = QStringLiteral("[RemoteControl]");
constexpr int kDefaultPort = 47800;
// Drop clients that send a single line larger than this.
constexpr int kMaxLineBytes = 1 << 20;

QJsonObject errorResult(const QString& message) {
    QJsonObject result;
    result.insert(QStringLiteral("ok"), false);
    result.insert(QStringLiteral("error"), message);
    return result;
}

QJsonObject okResult() {
    QJsonObject result;
    result.insert(QStringLiteral("ok"), true);
    return result;
}

QJsonValue doubleToJson(double value) {
    if (!std::isfinite(value)) {
        return QJsonValue(QJsonValue::Null);
    }
    return QJsonValue(value);
}

} // namespace

RemoteControlServer::RemoteControlServer(UserSettingsPointer pConfig,
        std::shared_ptr<PlayerManager> pPlayerManager,
        QObject* pParent)
        : QObject(pParent),
          m_pConfig(std::move(pConfig)),
          m_pPlayerManager(std::move(pPlayerManager)),
          m_pServer(new QTcpServer(this)) {
    connect(m_pServer,
            &QTcpServer::newConnection,
            this,
            &RemoteControlServer::slotNewConnection);
}

RemoteControlServer::~RemoteControlServer() {
    m_pServer->close();
}

bool RemoteControlServer::start() {
    if (!m_pConfig->getValue<bool>(ConfigKey(kConfigGroup, QStringLiteral("Enabled")), true)) {
        kLogger.info() << "Disabled in settings";
        return false;
    }
    const int port = m_pConfig->getValue<int>(
            ConfigKey(kConfigGroup, QStringLiteral("Port")), kDefaultPort);
    m_token = m_pConfig->getValueString(ConfigKey(kConfigGroup, QStringLiteral("Token")));

    // Only ever listen on the loopback interface.
    if (!m_pServer->listen(QHostAddress::LocalHost, static_cast<quint16>(port))) {
        kLogger.warning() << "Could not listen on 127.0.0.1:" << port
                          << m_pServer->errorString();
        return false;
    }
    kLogger.info() << "Listening on 127.0.0.1:" << port
                   << (m_token.isEmpty() ? "(no token)" : "(token required)");
    return true;
}

void RemoteControlServer::slotNewConnection() {
    while (QTcpSocket* pSocket = m_pServer->nextPendingConnection()) {
        m_buffers.insert(pSocket, QByteArray());
        m_authed.insert(pSocket, m_token.isEmpty());
        connect(pSocket, &QTcpSocket::readyRead, this, [this, pSocket]() {
            QByteArray& buffer = m_buffers[pSocket];
            buffer.append(pSocket->readAll());
            int newline;
            while ((newline = buffer.indexOf('\n')) >= 0) {
                const QByteArray line = buffer.left(newline).trimmed();
                buffer.remove(0, newline + 1);
                if (!line.isEmpty()) {
                    handleLine(pSocket, line);
                }
            }
            if (buffer.size() > kMaxLineBytes) {
                kLogger.warning() << "Request too large, closing connection";
                pSocket->disconnectFromHost();
            }
        });
        connect(pSocket, &QTcpSocket::disconnected, this, [this, pSocket]() {
            m_buffers.remove(pSocket);
            m_authed.remove(pSocket);
            pSocket->deleteLater();
        });
    }
}

void RemoteControlServer::handleLine(QTcpSocket* pSocket, const QByteArray& line) {
    QJsonParseError parseError;
    const QJsonDocument doc = QJsonDocument::fromJson(line, &parseError);
    QJsonObject response;
    if (parseError.error != QJsonParseError::NoError || !doc.isObject()) {
        response = errorResult(QStringLiteral("invalid JSON: ") + parseError.errorString());
    } else {
        const QJsonObject request = doc.object();
        response = dispatch(pSocket, request);
        if (request.contains(QStringLiteral("id"))) {
            response.insert(QStringLiteral("id"), request.value(QStringLiteral("id")));
        }
    }
    pSocket->write(QJsonDocument(response).toJson(QJsonDocument::Compact));
    pSocket->write("\n");
}

ControlProxy* RemoteControlServer::proxyFor(const QString& group, const QString& key) {
    const QString name = group + QLatin1Char(',') + key;
    auto it = m_proxies.constFind(name);
    if (it != m_proxies.constEnd()) {
        return it.value();
    }
    const ConfigKey configKey(group, key);
    // Never create controls on demand: only touch ones Mixxx already has.
    if (!ControlDoublePrivate::getControl(configKey, ControlFlag::NoWarnIfMissing)) {
        return nullptr;
    }
    auto* pProxy = new ControlProxy(configKey, this, ControlFlag::NoWarnIfMissing);
    if (!pProxy->valid()) {
        delete pProxy;
        return nullptr;
    }
    m_proxies.insert(name, pProxy);
    return pProxy;
}

QJsonObject RemoteControlServer::dispatch(QTcpSocket* pSocket, const QJsonObject& request) {
    const QString cmd = request.value(QStringLiteral("cmd")).toString();

    if (cmd == QLatin1String("auth")) {
        if (m_token.isEmpty() ||
                request.value(QStringLiteral("token")).toString() == m_token) {
            m_authed[pSocket] = true;
            return okResult();
        }
        return errorResult(QStringLiteral("bad token"));
    }
    if (!m_authed.value(pSocket, false)) {
        return errorResult(QStringLiteral("unauthorized: send {\"cmd\":\"auth\",\"token\":...} first"));
    }

    if (cmd == QLatin1String("ping")) {
        QJsonObject result = okResult();
        result.insert(QStringLiteral("app"), QStringLiteral("mixxx"));
        result.insert(QStringLiteral("version"), VersionStore::version());
        result.insert(QStringLiteral("numDecks"),
                static_cast<int>(m_pPlayerManager->numberOfDecks()));
        return result;
    }

    if (cmd == QLatin1String("get")) {
        const QJsonArray controls = request.value(QStringLiteral("controls")).toArray();
        QJsonArray values;
        for (const QJsonValue& entry : controls) {
            const QJsonArray pair = entry.toArray();
            ControlProxy* pProxy = proxyFor(pair.at(0).toString(), pair.at(1).toString());
            values.append(pProxy ? doubleToJson(pProxy->get()) : QJsonValue(QJsonValue::Null));
        }
        QJsonObject result = okResult();
        result.insert(QStringLiteral("values"), values);
        return result;
    }

    if (cmd == QLatin1String("set")) {
        const QJsonArray controls = request.value(QStringLiteral("controls")).toArray();
        QJsonArray missing;
        int applied = 0;
        for (const QJsonValue& entry : controls) {
            const QJsonArray triple = entry.toArray();
            const QString group = triple.at(0).toString();
            const QString key = triple.at(1).toString();
            const QJsonValue value = triple.at(2);
            ControlProxy* pProxy = proxyFor(group, key);
            if (!pProxy || !value.isDouble() || !std::isfinite(value.toDouble())) {
                missing.append(QJsonArray{group, key});
                continue;
            }
            pProxy->set(value.toDouble());
            ++applied;
        }
        QJsonObject result = okResult();
        result.insert(QStringLiteral("applied"), applied);
        if (!missing.isEmpty()) {
            result.insert(QStringLiteral("rejected"), missing);
        }
        return result;
    }

    if (cmd == QLatin1String("load")) {
        const QString group = request.value(QStringLiteral("group")).toString();
        const QString location = request.value(QStringLiteral("location")).toString();
        const bool play = request.value(QStringLiteral("play")).toBool(false);
        if (!m_pPlayerManager->getPlayer(group)) {
            return errorResult(QStringLiteral("unknown player group: ") + group);
        }
        if (location.isEmpty()) {
            return errorResult(QStringLiteral("location is required"));
        }
        m_pPlayerManager->slotLoadLocationToPlayer(location, group, play);
        return okResult();
    }

    if (cmd == QLatin1String("track")) {
        const QString group = request.value(QStringLiteral("group")).toString();
        const TrackPointer pTrack = PlayerInfo::instance().getTrackInfo(group);
        QJsonObject result = okResult();
        result.insert(QStringLiteral("loaded"), static_cast<bool>(pTrack));
        if (pTrack) {
            const TrackId id = pTrack->getId();
            // "trackId", not "id": "id" is the request id of every response.
            result.insert(QStringLiteral("trackId"),
                    id.isValid() ? QJsonValue(id.toVariant().toInt())
                                 : QJsonValue(QJsonValue::Null));
            result.insert(QStringLiteral("artist"), pTrack->getArtist());
            result.insert(QStringLiteral("title"), pTrack->getTitle());
            result.insert(QStringLiteral("album"), pTrack->getAlbum());
            result.insert(QStringLiteral("genre"), pTrack->getGenre());
            result.insert(QStringLiteral("location"), pTrack->getLocation());
            result.insert(QStringLiteral("bpm"), doubleToJson(pTrack->getBpm()));
            result.insert(QStringLiteral("key"), pTrack->getKeyText());
            result.insert(QStringLiteral("duration"), doubleToJson(pTrack->getDuration()));
        }
        return result;
    }

    if (cmd == QLatin1String("list")) {
        const QString groupFilter = request.value(QStringLiteral("group")).toString();
        QJsonArray controls;
        const auto instances = ControlDoublePrivate::getAllInstances();
        for (const auto& pControl : instances) {
            if (!pControl) {
                continue;
            }
            const ConfigKey& key = pControl->getKey();
            if (!groupFilter.isEmpty() && key.group != groupFilter) {
                continue;
            }
            controls.append(QJsonArray{key.group, key.item});
        }
        QJsonObject result = okResult();
        result.insert(QStringLiteral("controls"), controls);
        return result;
    }

    return errorResult(QStringLiteral("unknown cmd: ") + cmd);
}

// AI-generated code (Claude, an AI agent): end.
