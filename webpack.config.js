// Copyright (C) 2017-2023 Smart code 203358507

const path = require('path');
const fs = require('fs');
const os = require('os');
const { execSync } = require('child_process');
const webpack = require('webpack');
const threadLoader = require('thread-loader');
const HtmlWebPackPlugin = require('html-webpack-plugin');
const MiniCssExtractPlugin = require('mini-css-extract-plugin');
const WorkboxPlugin = require('workbox-webpack-plugin');
const CopyWebpackPlugin = require('copy-webpack-plugin');
const TerserPlugin = require('terser-webpack-plugin');
const packageJson = require('./package.json');

const COMMIT_HASH = execSync('git rev-parse HEAD').toString().trim();

const THREAD_LOADER = {
    loader: 'thread-loader',
    options: {
        name: 'shared-pool',
        workers: os.cpus().length,
    },
};

threadLoader.warmup(
    THREAD_LOADER.options,
    [
        'babel-loader',
        'ts-loader',
        'css-loader',
        'postcss-loader',
        'less-loader',
    ],
);

module.exports = (env, argv) => ({
    mode: argv.mode,
    devtool: argv.mode === 'production' ? 'source-map' : 'eval-source-map',
    entry: {
        main: './src/index.js',
        worker: '@stremio/stremio-core-web/worker',
        whisperWorker: './src/workers/whisperWorker.js',
        skipWorker: './src/workers/skipWorker.js',
        creditTextWorker: './src/workers/creditTextWorker.js'
    },
    output: {
        path: path.join(__dirname, 'build'),
        filename: `${COMMIT_HASH}/scripts/[name].js`,
        publicPath: process.env.PUBLIC_PATH || '/',
        clean: true,
    },
    module: {
        rules: [
            {
                test: /\.js$/,
                exclude: /node_modules/,
                use: [
                    THREAD_LOADER,
                    {
                        loader: 'babel-loader',
                        options: {
                            presets: [
                                '@babel/preset-env',
                                '@babel/preset-react'
                            ],
                        }
                    }
                ]
            },
            {
                test: /\.(ts|tsx)$/,
                exclude: /node_modules/,
                use: [
                    THREAD_LOADER,
                    {
                        loader: 'ts-loader',
                        options: {
                            happyPackMode: true,
                        }
                    }
                ]
            },
            {
                test: /\.less$/,
                exclude: /node_modules/,
                use: [
                    {
                        loader: MiniCssExtractPlugin.loader,
                        options: {
                            esModule: false
                        }
                    },
                    THREAD_LOADER,
                    {
                        loader: 'css-loader',
                        options: {
                            esModule: false,
                            importLoaders: 2,
                            modules: {
                                namedExport: false,
                                localIdentName: '[local]-[hash:base64:5]'
                            }
                        }
                    },
                    {
                        loader: 'postcss-loader',
                        options: {
                            postcssOptions: {
                                plugins: [
                                    require('cssnano')({
                                        preset: [
                                            'advanced',
                                            {
                                                autoprefixer: {
                                                    add: true,
                                                    remove: true,
                                                    flexbox: false,
                                                    grid: false
                                                },
                                                cssDeclarationSorter: true,
                                                calc: false,
                                                colormin: false,
                                                convertValues: false,
                                                discardComments: {
                                                    removeAll: true,
                                                },
                                                discardOverridden: false,
                                                discardUnused: false,
                                                mergeIdents: false,
                                                normalizeDisplayValues: false,
                                                normalizePositions: false,
                                                normalizeRepeatStyle: false,
                                                normalizeUnicode: false,
                                                normalizeUrl: false,
                                                reduceIdents: false,
                                                reduceInitial: false,
                                                zindex: false
                                            }
                                        ]
                                    })
                                ]
                            }
                        }
                    },
                    {
                        loader: 'less-loader',
                        options: {
                            lessOptions: {
                                strictMath: true,
                                ieCompat: false
                            }
                        }
                    }
                ]
            },
            {
                test: /\.ttf$/,
                exclude: /node_modules/,
                type: 'asset/resource',
                generator: {
                    filename: 'fonts/[name][ext][query]'
                }
            },
            {
                test: /\.(png|jpe?g|svg)$/,
                exclude: /node_modules/,
                type: 'asset/resource',
                generator: {
                    filename: 'images/[name][ext][query]'
                }
            },
            {
                // onnxruntime-web finds its WebAssembly from import.meta.url,
                // which webpack resolves through `document`, missing in the
                // credits text worker; it is given an absolute URL instead.
                test: /onnxruntime-web[\\/]dist[\\/]ort\.webgpu\.bundle\.min\.mjs$/,
                parser: { url: false },
            },
            {
                test: /\.wasm$/,
                type: 'asset/resource',
                generator: {
                    filename: `${COMMIT_HASH}/binaries/[name][ext][query]`
                }
            }
        ]
    },
    resolve: {
        extensions: ['.tsx', '.ts', '.js', '.json', '.less', '.wasm'],
        alias: {
            'stremio': path.resolve(__dirname, 'src'),
            'stremio-router': path.resolve(__dirname, 'src', 'router')
        }
    },
    ignoreWarnings: [
        {
            module: /@huggingface\/transformers/,
            message: /Critical dependency/,
        },
    ],
    devServer: {
        host: '0.0.0.0',
        port: 8080,
        static: false,
        hot: false,
        server: 'http',
        liveReload: false,
        allowedHosts: 'all',
        client: false,
        proxy: [
            {
                context: ['/trakt-api'],
                target: 'https://api.trakt.tv',
                pathRewrite: { '^/trakt-api': '' },
                changeOrigin: true,
                secure: true,
                headers: {
                    'User-Agent': 'Stremio-Web/5.0',
                },
                onProxyReq: (proxyReq) => {
                    // Remove headers that trigger Cloudflare challenge
                    proxyReq.removeHeader('origin');
                    proxyReq.removeHeader('referer');
                },
            },
            {
                context: ['/streaming-server'],
                target: 'http://127.0.0.1:11470',
                pathRewrite: { '^/streaming-server': '' },
                changeOrigin: true,
                secure: false,
            },
        ],
    },
    optimization: {
        minimize: true,
        minimizer: [
            new TerserPlugin({
                test: /\.js$/,
                extractComments: false,
                terserOptions: {
                    ecma: 5,
                    mangle: true,
                    warnings: false,
                    output: {
                        comments: false,
                        beautify: false,
                        wrap_iife: true
                    }
                }
            })
        ]
    },
    plugins: [
        new webpack.ProgressPlugin(),
        new webpack.EnvironmentPlugin({
            SENTRY_DSN: null,
            // Optional free Cloudflare Worker CORS proxy (see worker/). Used only
            // on iOS/remote origins for Trakt sync + auto-pick preflight; null
            // (default) keeps the previous behavior on every other platform.
            CORS_PROXY_URL: null,
            ...env,
            SERVICE_WORKER_DISABLED: false,
            DEBUG: argv.mode !== 'production',
            VERSION: packageJson.version,
            COMMIT_HASH
        }),
        new webpack.ProvidePlugin({
            Buffer: ['buffer', 'Buffer']
        }),
        argv.mode === 'production' &&
            // InjectManifest lets us ship a custom service worker (src/service-worker.js)
            // with a per-URL random-expiry plugin for image caches — something the
            // declarative GenerateSW config can't express.
            new WorkboxPlugin.InjectManifest({
                swSrc: './src/service-worker.js',
                swDest: 'service-worker.js',
                maximumFileSizeToCacheInBytes: 20000000,
                // Everything listed must download or nothing is kept, so only
                // what Neo needs to open and play offline. .well-known isn't
                // even published (deploy.sh skips dotfiles); the text and
                // speech models need a 20 MB engine that is over the limit.
                // scripts/check-offline-copy.js checks the result.
                exclude: [
                    /\.map$/,
                    /^\.well-known\//,
                    /^screenshots\//,
                    /\/scripts\/(?:whisperWorker|creditTextWorker)\.js$/,
                    /\.mjs$/,
                ],
            }),
        new CopyWebpackPlugin({
            patterns: [
                { from: 'assets/favicons', to: 'favicons' },
                { from: 'assets/images', to: 'images' },
                { from: 'assets/screenshots/*.webp', to: 'screenshots/[name][ext]' },
                { from: '.well-known', to: '.well-known' },
                { from: 'manifest.json', to: 'manifest.json' },
                // onnxruntime's WebGPU glue script for the credits text worker
                // (creditTextWorker), next to its binary, which the wasm rule
                // already puts in binaries/ for subtitle sync (one onnxruntime-web
                // version in the tree, so the two match).
                { from: 'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.mjs', to: `${COMMIT_HASH}/binaries/[name][ext]` },
            ]
        }),
        new MiniCssExtractPlugin({
            filename: `${COMMIT_HASH}/styles/[name].css`
        }),
        new HtmlWebPackPlugin({
            template: './src/index.html',
            // The workers are started by the code that needs them, not by the page.
            chunks: ['main'],
            inject: false,
            scriptLoading: 'blocking',
            faviconsPath: 'favicons',
            imagesPath: 'images',
            // Text for index.html to start as a worker, see there
            openingAnimation: fs.readFileSync(path.join(__dirname, 'src', 'openingAnimation.js'), 'utf8'),
        }),
    ].filter(Boolean)
});
